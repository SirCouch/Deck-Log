"""Reproducible Phase 3 fitting and GroupKFold validation pipeline for mcEstimate (~MC imputation).

Evaluates and fits Match Contribution imputation models on complete replay summaries (.json / .json.gz)
using arena-grouped cross-validation (GroupKFold on meta.arena / battle id) so all 24 players of a battle
remain in the same fold (preventing zero-sum team-damage leakage). Solves L2-regularized least squares via
Householder QR factorization rather than normal-equation matrix inversion.
"""
from __future__ import annotations

import gzip
import json
import math
import os
import sys
from dataclasses import dataclass
from typing import Any

CLASSES = ('DD', 'CA', 'BB', 'CV', 'SS')
MC_PENALTY = {'DD': 0.0, 'SS': 0.0, 'CV': 0.0, 'CA': 40.0, 'BB': 150.0}
LEGACY_MC_REST: dict[str, tuple[float, float]] = {
    'DD': (10.0, 24.0), 'CA': (70.0, 11.0), 'BB': (100.0, 5.0), 'CV': (170.0, -1.0), 'SS': (0.0, 16.0),
}
LEGACY_MC_TEAM = 230.0


@dataclass(frozen=True)
class PlayerBattleRow:
    arena_id: str
    ship_id: int
    cls: str
    damage: float
    weighted_damage: float
    pri_share: float
    kills: float
    alive_sec: float
    sunk: bool
    exp_dmg: float
    exp_kills: float
    team_exp_dmg: float
    true_rest: float
    true_mc: float


def mc_damage(weighted_dmg: float, exp_dmg: float) -> float:
    return 550.0 * max(0.0, (weighted_dmg / exp_dmg - 0.4) / 0.6)


def mc_kills(kills: float, exp_kills: float) -> float:
    return 150.0 * max(0.0, (kills / exp_kills - 0.1) / 0.9)


def spot_score(ratio: float) -> float:
    if ratio <= 1.0:
        return 1150.0 * ratio
    if ratio <= 2.0:
        return 1150.0 + (ratio - 1.0) * 600.0
    if ratio <= 7.0 / 3.0:
        return 1750.0 + (ratio - 2.0) * 3.0 * 700.0
    return 2450.0 + (ratio - 7.0 / 3.0) * 975.0


def _clamp(v: float, lo: float, hi: float) -> float:
    return min(hi, max(lo, v))


def load_summary(path: str) -> dict[str, Any]:
    if path.endswith('.gz'):
        with gzip.open(path, 'rt', encoding='utf-8') as f:
            data: dict[str, Any] = json.load(f)
            return data
    with open(path, encoding='utf-8') as f:
        out: dict[str, Any] = json.load(f)
        return out


def extract_rows(summary: dict[str, Any], expected: dict[int, tuple[float, float, float]] | None = None) -> list[PlayerBattleRow]:
    """Extract supervised PlayerBattleRow records from a completed rated battle summary."""
    meta = summary.get('meta') or {}
    players = [p for p in (summary.get('players') or []) if isinstance(p, dict)]
    if not players or not any(isinstance(p.get('res'), dict) and isinstance(p['res'].get('dx'), dict) for p in players):
        return []
    arena_id = str(meta.get('arena') or summary.get('id') or meta.get('date') or 'unknown')
    t_start = float(meta.get('start') or 0.0)
    t_end = float(meta.get('end') or 0.0)
    seen = bool(meta.get('seen'))

    by_ent = {int(p['e']): p for p in players if isinstance(p.get('e'), int)}
    # Build ship expectations fallback from empirical class medians if external expected.json is not supplied
    cls_defaults = {'DD': (38000.0, 0.75, 0.5), 'CA': (58000.0, 0.75, 0.5), 'BB': (76000.0, 0.80, 0.5), 'CV': (72000.0, 0.85, 0.5), 'SS': (36000.0, 0.70, 0.5)}
    exp_map: dict[int, tuple[float, float, float]] = dict(expected or {})
    for p in players:
        sid = int(p.get('ship') or 0)
        if sid and sid not in exp_map and p.get('cls') in cls_defaults:
            exp_map[sid] = cls_defaults[str(p['cls'])]

    team_ctx: dict[int, dict[str, float]] = {}
    cls_ctx: dict[str, dict[str, float]] = {}
    for p in players:
        r = p.get('res')
        if not isinstance(r, dict) or not isinstance(r.get('dmg'), (int, float)):
            continue
        tm = int(p.get('team') or 0)
        tc = team_ctx.setdefault(tm, {'dmg': 0.0, 'dealers': 0.0, 'players': 0.0, 'pot': 0.0})
        tc['dmg'] += float(r['dmg'])
        tc['dealers'] += 1.0
        if (p.get('hp') or 0) > 0:
            tc['players'] += 1.0
            tc['pot'] += float(r.get('pot') or 0.0)
            cc = cls_ctx.setdefault(str(p.get('cls') or ''), {'players': 0.0, 'pot': 0.0})
            cc['players'] += 1.0
            cc['pot'] += float(r.get('pot') or 0.0)

    # Compute hit-log priority share per shooter entity
    hit_cols = summary.get('hitCols') or []
    io = hit_cols.index('o') if 'o' in hit_cols else -1
    iv = hit_cols.index('v') if 'v' in hit_cols else -1
    hit_counts: dict[int, list[int]] = {}
    if io >= 0 and iv >= 0:
        for h in summary.get('hits') or []:
            shooter_e, victim_e = int(h[io]), int(h[iv])
            counts = hit_counts.setdefault(shooter_e, [0, 0])
            counts[0] += 1
            v_cls = (by_ent.get(victim_e) or {}).get('cls')
            if v_cls in ('DD', 'SS'):
                counts[1] += 1

    out: list[PlayerBattleRow] = []
    for p in players:
        r = p.get('res')
        cls = str(p.get('cls') or '')
        sid = int(p.get('ship') or 0)
        tm = int(p.get('team') or 0)
        if not isinstance(r, dict) or cls not in MC_PENALTY or (p.get('hp') or 0) <= 0 or sid not in exp_map or tm not in team_ctx:
            continue
        dmg = float(r.get('dmg') or 0.0)
        kills = float(r.get('kills') or 0.0)
        pot = float(r.get('pot') or 0.0)
        priority = 0.0
        for vs_row in r.get('vs') or []:
            victim = by_ent.get(int(vs_row[0]))
            if victim and victim.get('cls') in ('DD', 'SS'):
                priority += float(vs_row[1] or 0.0)
        weighted = dmg + 0.2 * priority

        tc = team_ctx[tm]
        rest = 0.0
        if tc['dmg'] > 0 and tc['dealers'] > 0:
            rest += 200.0 * (dmg / tc['dmg']) * tc['dealers']
        cls_stat = cls_ctx.get(cls)
        if cls_stat and cls_stat['players'] > 1.0 and cls_stat['pot'] - pot > 0.0 and tc['pot'] > 0.0:
            class_ratio = pot / ((cls_stat['pot'] - pot) / (cls_stat['players'] - 1.0))
            team_ratio = pot / tc['pot'] * tc['players']
            rest += _clamp(100.0 * (min(class_ratio, team_ratio) - 1.0), 0.0, 150.0) - MC_PENALTY[cls] * _clamp((0.5 - class_ratio) / 0.5, 0.0, 1.0)
        if isinstance(r.get('spot'), (int, float)):
            base = 35000.0 if cls in ('CA', 'BB') else 75000.0
            ships_spotted = float(r.get('ssd') or 0.0)
            ratio = 0.5 * float(r['spot']) / base + 0.5 * ships_spotted / (base / 65000.0)
            rest += 0.2 * spot_score(ratio)
        if isinstance(r.get('obj'), dict):
            o = r['obj']
            pts_sum = sum(float(o.get(k) or 0.0) for k in (
                'cp_base_capture', 'cp_neutral_capture', 'cp_team_capture',
                'cp_base_block', 'cp_neutral_block', 'cp_team_block', 'cp_earning_block',
                'cp_base_drop', 'cp_neutral_drop', 'cp_team_drop',
                'cp_battle_end_base', 'cp_battle_end_neutral', 'cp_battle_end_team',
            )) + 0.25 * float(o.get('cp_hold') or 0.0)
            rest += pts_sum / 100.0
        if isinstance(r.get('aa'), list) and len(r['aa']) >= 3:
            rest += 3.0 * float(r['aa'][0]) + 0.75 * float(r['aa'][1]) + float(r['aa'][2]) / 2000.0
        if seen:
            rest += 25.0 * float(len(p.get('cb') or ()))

        exp_d, exp_k, _ = exp_map[sid]
        mates_d = [exp_map[int(q['ship'])][0] for q in players if int(q.get('team') or 0) == tm and int(q.get('ship') or 0) in exp_map]
        team_avg = sum(mates_d) / len(mates_d) if mates_d else exp_d
        died = p.get('died')
        sunk = died is not None
        alive = float(r.get('life') or (max(0.0, float(died) - t_start) if died is not None else max(0.0, t_end - t_start)))
        hc = hit_counts.get(int(p['e']), [0, 0])
        pri_share = hc[1] / hc[0] if hc[0] >= 3 else 0.0
        true_mc = mc_damage(weighted, exp_d) + mc_kills(kills, exp_k) + rest
        out.append(PlayerBattleRow(
            arena_id=arena_id, ship_id=sid, cls=cls, damage=dmg, weighted_damage=weighted,
            pri_share=pri_share, kills=kills, alive_sec=alive, sunk=sunk, exp_dmg=exp_d,
            exp_kills=exp_k, team_exp_dmg=team_avg, true_rest=rest, true_mc=true_mc,
        ))
    return out


def group_kfold_splits(rows: list[PlayerBattleRow], n_splits: int = 5) -> list[tuple[list[PlayerBattleRow], list[PlayerBattleRow]]]:
    """Deterministic arena-grouped K-fold splitter: keeps all players from one arena in the same fold."""
    arenas: dict[str, list[PlayerBattleRow]] = {}
    for row in rows:
        arenas.setdefault(row.arena_id, []).append(row)
    sorted_arenas = sorted(arenas.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    k = min(max(1, n_splits), len(sorted_arenas))
    if k <= 1:
        return [(rows, rows)]
    fold_bins: list[list[PlayerBattleRow]] = [[] for _ in range(k)]
    fold_sizes = [0] * k
    for _arena_id, group_rows in sorted_arenas:
        idx = min(range(k), key=lambda i: fold_sizes[i])
        fold_bins[idx].extend(group_rows)
        fold_sizes[idx] += len(group_rows)
    splits: list[tuple[list[PlayerBattleRow], list[PlayerBattleRow]]] = []
    for val_idx in range(k):
        train_rows = [r for i, b in enumerate(fold_bins) if i != val_idx for r in b]
        val_rows = list(fold_bins[val_idx])
        splits.append((train_rows, val_rows))
    return splits


def qr_least_squares(x_mat: list[list[float]], y_vec: list[float], l2_reg: float = 1.0) -> list[float]:
    """Solve min_w ||X w - y||_2^2 + l2_reg * ||w||_2^2 via Householder QR (no (X^T X)^-1 inversion)."""
    n_obs = len(x_mat)
    n_feat = len(x_mat[0]) if n_obs else 0
    aug_a: list[list[float]] = [list(row) for row in x_mat]
    aug_y: list[float] = list(y_vec)
    if l2_reg > 0.0:
        lam = math.sqrt(l2_reg)
        for j in range(n_feat):
            reg_row = [0.0] * n_feat
            reg_row[j] = lam
            aug_a.append(reg_row)
            aug_y.append(0.0)
    m = len(aug_a)
    for k in range(n_feat):
        norm_sq = sum(aug_a[i][k] * aug_a[i][k] for i in range(k, m))
        if norm_sq <= 1e-24:
            continue
        norm_x = math.sqrt(norm_sq)
        alpha = -math.copysign(norm_x, aug_a[k][k])
        v = [aug_a[i][k] for i in range(k, m)]
        v[0] -= alpha
        v_norm_sq = sum(val * val for val in v)
        if v_norm_sq <= 1e-24:
            continue
        for j in range(k, n_feat):
            dot = sum(v[i - k] * aug_a[i][j] for i in range(k, m))
            factor = 2.0 * dot / v_norm_sq
            for i in range(k, m):
                aug_a[i][j] -= factor * v[i - k]
        dot_y = sum(v[i - k] * aug_y[i] for i in range(k, m))
        factor_y = 2.0 * dot_y / v_norm_sq
        for i in range(k, m):
            aug_y[i] -= factor_y * v[i - k]
    w = [0.0] * n_feat
    for i in range(n_feat - 1, -1, -1):
        rhs = aug_y[i] - sum(aug_a[i][j] * w[j] for j in range(i + 1, n_feat))
        diag = aug_a[i][i]
        w[i] = rhs / diag if abs(diag) > 1e-12 else 0.0
    return w


def predict_legacy(row: PlayerBattleRow) -> float:
    b0, b1 = LEGACY_MC_REST[row.cls]
    return mc_damage(row.damage, row.exp_dmg) + mc_kills(row.kills, row.exp_kills) + b0 + b1 * (row.alive_sec / 60.0) + LEGACY_MC_TEAM * (row.damage / row.team_exp_dmg)


def predict_calibrated(row: PlayerBattleRow) -> float:
    b0, b1 = LEGACY_MC_REST[row.cls]
    w_dmg = row.damage * (1.0 + 0.2 * row.pri_share)
    intercept = b0
    if row.sunk and row.alive_sec < 540.0:
        surv = max(0.0, min(1.0, row.alive_sec / 540.0))
        intercept = b0 * surv - (1.0 - surv) * 0.5 * MC_PENALTY[row.cls]
    return max(0.0, mc_damage(w_dmg, row.exp_dmg) + mc_kills(row.kills, row.exp_kills) + intercept + b1 * (row.alive_sec / 60.0) + LEGACY_MC_TEAM * (row.damage / row.team_exp_dmg))


def evaluate_predictions(rows: list[PlayerBattleRow], preds: list[float]) -> dict[str, Any]:
    if not rows:
        return {'n': 0, 'mae': 0.0, 'rmse': 0.0, 'bias': 0.0, 'slices': {}}
    errs = [p - r.true_mc for r, p in zip(rows, preds, strict=True)]
    n = len(errs)
    mae = sum(abs(e) for e in errs) / n
    rmse = math.sqrt(sum(e * e for e in errs) / n)
    bias = sum(errs) / n
    slices: dict[str, dict[str, float]] = {}
    for label, lo, hi in (('low_lt_600', -1e9, 600.0), ('mid_600_1100', 600.0, 1100.0), ('high_ge_1100', 1100.0, 1e9)):
        sub = [e for r, e in zip(rows, errs, strict=True) if lo <= r.true_mc < hi]
        if sub:
            slices[label] = {
                'n': float(len(sub)),
                'mae': round(sum(abs(e) for e in sub) / len(sub), 2),
                'bias': round(sum(sub) / len(sub), 2),
            }
    return {'n': n, 'mae': round(mae, 2), 'rmse': round(rmse, 2), 'bias': round(bias, 2), 'slices': slices}


def run_benchmark_ladder(rows: list[PlayerBattleRow], n_splits: int = 5) -> dict[str, Any]:
    """Run Phase 3 benchmark ladder (Dummy -> Legacy OLS -> Exit-Aware Calibrated -> QR Ridge) on GroupKFold."""
    splits = group_kfold_splits(rows, n_splits=n_splits)
    dummy_preds: list[float] = []
    legacy_preds: list[float] = []
    calib_preds: list[float] = []
    ridge_preds: list[float] = []
    eval_rows: list[PlayerBattleRow] = []

    def features(r: PlayerBattleRow) -> list[float]:
        vec = [1.0 if r.cls == c else 0.0 for c in CLASSES]
        vec += [(r.alive_sec / 60.0) if r.cls == c else 0.0 for c in CLASSES]
        vec.append(r.damage / r.team_exp_dmg)
        vec.append((1.0 - min(1.0, r.alive_sec / 540.0)) if r.sunk and r.alive_sec < 540.0 else 0.0)
        return vec

    for train_r, val_r in splits:
        mean_rest = sum(r.true_rest for r in train_r) / max(1, len(train_r))
        x_tr = [features(r) for r in train_r]
        y_tr = [r.true_rest for r in train_r]
        w_ridge = qr_least_squares(x_tr, y_tr, l2_reg=2.0)
        for r in val_r:
            eval_rows.append(r)
            dummy_preds.append(mc_damage(r.damage, r.exp_dmg) + mc_kills(r.kills, r.exp_kills) + mean_rest)
            legacy_preds.append(predict_legacy(r))
            calib_preds.append(predict_calibrated(r))
            x_v = features(r)
            rest_hat = sum(wi * xi for wi, xi in zip(w_ridge, x_v, strict=True))
            w_dmg = r.damage * (1.0 + 0.2 * r.pri_share)
            ridge_preds.append(max(0.0, mc_damage(w_dmg, r.exp_dmg) + mc_kills(r.kills, r.exp_kills) + rest_hat))

    return {
        'arenas': len({r.arena_id for r in rows}),
        'rows': len(rows),
        'dummy': evaluate_predictions(eval_rows, dummy_preds),
        'legacy_ols': evaluate_predictions(eval_rows, legacy_preds),
        'calibrated_mc_estimate': evaluate_predictions(eval_rows, calib_preds),
        'qr_ridge_oof': evaluate_predictions(eval_rows, ridge_preds),
    }


def collect_summaries(paths: list[str]) -> list[PlayerBattleRow]:
    rows: list[PlayerBattleRow] = []
    for p in paths:
        if os.path.isdir(p):
            for name in sorted(os.listdir(p)):
                if name.endswith(('.json', '.json.gz')):
                    rows.extend(extract_rows(load_summary(os.path.join(p, name))))
        elif os.path.isfile(p):
            rows.extend(extract_rows(load_summary(p)))
    return rows


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.abspath(os.path.join(here, '..', '..'))
    targets = sys.argv[1:] or [os.path.join(root, 'test', 'replays'), os.path.join(root, 'replay', 'sample.json')]
    all_rows = collect_summaries(targets)
    report = run_benchmark_ladder(all_rows)
    print(json.dumps(report, indent=2))
