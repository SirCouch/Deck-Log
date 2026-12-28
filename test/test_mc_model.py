"""Phase 3 validation tests for tools/replay/fit_mc_estimate.py (GroupKFold, QR Ridge, and low-MC bias calibration)."""
from __future__ import annotations

import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..'))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'replay'))
import fit_mc_estimate as fm  # noqa: E402


class FitMcEstimateTest(unittest.TestCase):
    def test_group_kfold_never_splits_an_arena_across_train_and_val(self) -> None:
        rows = [
            fm.PlayerBattleRow(
                arena_id='arena_%d' % (i // 6), ship_id=1, cls='BB', damage=50000.0, weighted_damage=50000.0,
                pri_share=0.0, kills=1.0, alive_sec=400.0, sunk=True, exp_dmg=60000.0, exp_kills=0.8,
                team_exp_dmg=60000.0, true_rest=200.0, true_mc=750.0,
            )
            for i in range(30)
        ]
        splits = fm.group_kfold_splits(rows, n_splits=5)
        self.assertEqual(len(splits), 5)
        for train_r, val_r in splits:
            train_arenas = {r.arena_id for r in train_r}
            val_arenas = {r.arena_id for r in val_r}
            self.assertEqual(train_arenas & val_arenas, set(), 'an arena must never appear in both train and val')

    def test_qr_least_squares_recovers_known_linear_weights_without_matrix_inversion(self) -> None:
        x_mat = [[1.0, 0.0], [1.0, 1.0], [1.0, 2.0], [1.0, 3.0], [0.0, 2.0]]
        y_vec = [2.0 * r[0] + 5.0 * r[1] for r in x_mat]
        w = fm.qr_least_squares(x_mat, y_vec, l2_reg=0.0)
        self.assertAlmostEqual(w[0], 2.0, places=9)
        self.assertAlmostEqual(w[1], 5.0, places=9)

    def test_calibrated_mc_estimate_reduces_positive_bias_on_low_mc_early_sunk_slice(self) -> None:
        rows = fm.collect_summaries([os.path.join(ROOT, 'test', 'replays'), os.path.join(ROOT, 'replay', 'sample.json')])
        self.assertGreaterEqual(len(rows), 24)
        report = fm.run_benchmark_ladder(rows, n_splits=2)
        self.assertLess(report['calibrated_mc_estimate']['mae'], report['dummy']['mae'])
        legacy_low_bias = report['legacy_ols']['slices']['low_lt_600']['bias']
        calib_low_bias = report['calibrated_mc_estimate']['slices']['low_lt_600']['bias']
        self.assertLess(abs(calib_low_bias), abs(legacy_low_bias), 'early-sunk calibration reduces low-MC overestimation')


if __name__ == '__main__':
    unittest.main()
