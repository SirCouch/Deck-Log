from __future__ import annotations

# Blowfish's initial tables are the hexadecimal digits of pi. Compute them
# rather than copying a table: 18 + 4*256 = 1042 words of 32 bits.
def pi_words(n_words: int) -> list[int]:
    bits = n_words * 32 + 64
    one = 1 << bits

    def arctan_inv(x: int) -> int:
        total = term = one // x
        x2, k, sign = x * x, 3, -1
        while term:
            term //= x2
            total += sign * (term // k)
            sign, k = -sign, k + 2
        return total

    pi = 4 * (4 * arctan_inv(5) - arctan_inv(239))
    frac = pi - 3 * one
    return [(frac >> (bits - 32 * (i + 1))) & 0xFFFFFFFF for i in range(n_words)]


if __name__ == '__main__':
    import base64
    import struct
    import sys
    w = pi_words(1042)
    assert w[0] == 0x243F6A88 and w[1] == 0x85A308D3 and w[18] == 0xD1310BA6, [hex(x) for x in w[:3]]
    sys.stdout.write(base64.b64encode(struct.pack('>1042I', *w)).decode())
