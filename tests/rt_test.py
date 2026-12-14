"""Unit-test the arithmetic runtime (sdk/ft60f01x/rt) by calling each routine directly on fmdsim.

Builds a program that references every helper with scripts/ft60cc.sh, reads symbol addresses
from the gplink map, then for each routine: load args into W/STK00.. (SDCC convention, MSB first),
randomise the current RAM bank, run until it returns, compare the full-width result with C semantics.

usage: python tests/rt_test.py [--n 3000] [--exhaustive8]
"""
import argparse, os, random, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from fmdsim import FMDSim, Halt
from fmdconv import read_ihex

SRC = r'''
#include <ft60f01x.h>
volatile uint8_t a8, b8, r8; volatile int8_t s8, t8, q8;
volatile uint16_t a16, b16, r16; volatile int16_t s16, t16, q16;
volatile uint32_t a32, b32, r32; volatile int32_t s32, t32, q32;
void main(void) {
  r8 = a8 * b8; r8 = a8 / b8; r8 = a8 % b8; q8 = s8 / t8; q8 = s8 % t8; q8 = s8 * t8;
  r16 = a16 * b16; r16 = a16 / b16; r16 = a16 % b16; q16 = s16 / t16; q16 = s16 % t16;
  r32 = a32 * b32; r32 = a32 / b32; r32 = a32 % b32; q32 = s32 / t32; q32 = s32 % t32;
}
void mixed(void) {             /* never called: only links the mixed-sign helpers */
  __asm
  extern __mulsuchar
  extern __muluschar
  call __mulsuchar
  call __muluschar
  __endasm;
}
'''
# name: (arg bytes, signed, op, result bytes)
ROUTINES = {
    '__muluchar': (1, False, '*', 2), '__mulschar': (1, True, '*', 2),
    '__mulsuchar': (1, (True, False), '*', 2), '__muluschar': (1, (False, True), '*', 2),
    '__divuchar': (1, False, '/', 2), '__moduchar': (1, False, '%', 2),
    '__divschar': (1, True, '/', 2), '__modschar': (1, True, '%', 2),
    '__mulint': (2, False, '*', 2), '__divuint': (2, False, '/', 2), '__moduint': (2, False, '%', 2),
    '__divsint': (2, True, '/', 2), '__modsint': (2, True, '%', 2),
    '__mullong': (4, False, '*', 4), '__divulong': (4, False, '/', 4), '__modulong': (4, False, '%', 4),
    '__divslong': (4, True, '/', 4), '__modslong': (4, True, '%', 4),
}


def to_wsl(p):
    p = os.path.abspath(p).replace('\\', '/')
    return f'/mnt/{p[0].lower()}{p[2:]}'


def build():
    wd = os.path.join(ROOT, 'tests', 'rt_build')
    os.makedirs(wd, exist_ok=True)
    open(os.path.join(wd, 'rt.c'), 'w', newline='\n').write(SRC)
    r = subprocess.run(['wsl', '-d', os.environ.get('FMD_WSL', 'Ubuntu-24.04'), '--cd', to_wsl(ROOT), '--',
                        'bash', 'scripts/ft60cc.sh', '-o', 'tests/rt_build/out/rt', 'tests/rt_build/rt.c'],
                       capture_output=True, text=True, env=dict(os.environ, MSYS_NO_PATHCONV='1'))
    if r.returncode:
        sys.exit('build failed:\n' + r.stdout + r.stderr)
    syms = {}
    for m in re.finditer(r'^\s*(\S+)\s+(0x[0-9a-f]+)\s+(program|data)\s', open(os.path.join(wd, 'out', 'build', 'rt.pic14.map')).read(), re.M):
        syms.setdefault(m.group(1), int(m.group(2), 16))
    return read_ihex(os.path.join(wd, 'out', 'rt.hex')), syms


def wrap(v, bits, signed):
    v &= (1 << bits) - 1
    return v - (1 << bits) if signed and v >> (bits - 1) else v


def expected(op, a, b, nbytes, signed, rbytes):
    if op == '*': r = a * b
    else:
        q = abs(a) // abs(b) * (1 if (a < 0) == (b < 0) else -1)
        r = q if op == '/' else a - b * q
    return r & ((1 << (8 * rbytes)) - 1)


def call(words, syms, name, args, rng):
    sim = FMDSim(words)
    stk = [syms[f'STK{i:02d}'] for i in range(13)]
    sim.ram[3] = 0x18 | (rng.getrandbits(1) << 5)       # random bank
    for r in range(13):
        sim.ram[stk[r]] = rng.getrandbits(8)             # garbage in scratch
    sim.w = args[0]
    for i, v in enumerate(args[1:]):
        sim.ram[stk[i]] = v
    RET = 0x1FF0
    sim.stack = [RET]
    sim.pc = syms[name]
    while sim.pc != RET:
        sim.step()
        if sim.cycles > 200000:
            raise Halt('timeout')
    res = [sim.w] + [sim.ram[stk[i]] for i in range(7)]
    return res, sim.cycles, 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--n', type=int, default=3000)
    ap.add_argument('--exhaustive8', action='store_true')
    ap.add_argument('--seed', type=int, default=7)
    a = ap.parse_args()
    rng = random.Random(a.seed)
    words, syms = build()
    bad_total = 0
    for name, (nb, signed, op, rb) in ROUTINES.items():
        bits = 8 * nb
        if isinstance(signed, tuple):                     # mixed-sign 8-bit helper: all 65536 pairs
            rx = range(-128, 128) if signed[0] else range(256)
            ry = range(-128, 128) if signed[1] else range(256)
            cases = [(x, y) for x in rx for y in ry]
            signed = True
            lo = None
        else:
            lo, hi = (-(1 << (bits - 1)), (1 << (bits - 1)) - 1) if signed else (0, (1 << bits) - 1)
            edge = sorted(v for v in {lo, lo + 1, -1 if signed else 1, 0, 1, 2, 3, 7, 10, 127, 128, 255, 256, hi - 1, hi} if lo <= v <= hi)
            cases = [(x, y) for x in edge for y in edge]
        if lo is None:
            pass
        elif nb == 1 and (a.exhaustive8 or not signed):
            cases = [(x, y) for x in range(lo, hi + 1) for y in range(lo, hi + 1)] if a.exhaustive8 else cases + \
                    [(rng.randint(lo, hi), rng.randint(lo, hi)) for _ in range(a.n)]
        else:
            cases += [(rng.randint(lo, hi), rng.randint(lo, hi)) for _ in range(a.n)]
            cases += [(rng.randint(lo, hi), rng.randint(lo, hi) >> rng.randrange(bits)) for _ in range(a.n // 2)]
        bad, maxcyc = 0, 0
        for x, y in cases:
            if op in '/%' and y == 0:
                continue
            if signed and op == '/' and x == lo and y == -1 and nb > 1:
                continue                                  # overflow: UB in C (int-sized types)
            args = [(x >> (8 * (nb - 1 - i))) & 0xFF for i in range(nb)] + \
                   [(y >> (8 * (nb - 1 - i))) & 0xFF for i in range(nb)]
            try:
                res, cyc, _ = call(words, syms, name, args, rng)
            except Halt as h:
                print(f'  {name}({x},{y}): {h}'); bad += 1; continue
            got = 0
            for i in range(rb):
                got = (got << 8) | res[i]
            want = expected(op, x, y, nb, signed, rb)
            maxcyc = max(maxcyc, cyc)
            if got != want:
                bad += 1
                if bad <= 5:
                    print(f'  {name}({x}, {y}) = 0x{got:0{2*rb}X}, want 0x{want:0{2*rb}X}')
        print(f'{name:12s} {len(cases):6d} cases  {"OK " if not bad else f"{bad} FAIL"}  max {maxcyc} cycles')
        bad_total += bad
    print('ALL PASS' if not bad_total else f'{bad_total} FAILURES')
    sys.exit(1 if bad_total else 0)


if __name__ == '__main__':
    main()
