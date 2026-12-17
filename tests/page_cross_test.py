"""Computed jumps and RETLW tables that straddle a 256-word boundary (PCL is 8 bits; PCLATH must take the
carry). A nop filler is swept so that the switch tables (a RETLW table and a GOTO table) and a const lookup table
land across 0x100 at
many offsets; every placement must run correctly in the simulator. Open toolchain only.

usage: python tests/page_cross_test.py          (FMD_RUNNER=docker to use the toolchain image)
"""
import os, re, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import difftest as D

SRC = D.PRELUDE + r"""
const uint8_t tab[24] = {3,1,4,1,5,9,2,6,5,3,5,8,9,7,9,3,2,3,8,4,6,2,6,4};
volatile uint8_t sel;
void pad(void) { PADDING }
uint8_t sw(uint8_t x) {
  switch (x) {
  case 0: return 10; case 1: return 20; case 2: return 30; case 3: return 40; case 4: return 50;
  case 5: return 60; case 6: return 70; case 7: return 80; case 8: return 90; case 9: return 100;
  case 10: return 110; case 11: return 120; case 12: return 130; case 13: return 140;
  default: return 1;
  }
}
uint8_t g;
uint8_t sw2(uint8_t x) {         /* case bodies that are not constants: stays a GOTO table */
  switch (x) {
  case 0: g = 7; break; case 1: g += 3; break; case 2: g ^= 0x55; break; case 3: g = sel; break;
  case 4: g <<= 1; break; case 5: g--; break;
  default: g = 0;
  }
  return g;
}
void main(void) {
  uint8_t i, sum = 0;
  pad();
  for (i = 0; i < 16; i++) { sel = i; if (sw(sel) != (i < 14 ? 10 * (i + 1) : 1)) LOG(1); }
  for (i = 0; i < 24; i++) { sel = i; sum += tab[sel]; }
  if (sum != 115) LOG(2);
  for (i = 0, sum = 0; i < 8; i++) { sel = i; sum += sw2(sel); }
  if (sum != 126) LOG(3);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""


def spans(mapfile):
    """(name, start, end) of the code symbols, from the gplink map, sorted by address."""
    syms = sorted({(int(a, 16), n) for n, a in re.findall(r'^\s+(\S+)\s+0x([0-9a-f]+)\s+program', open(mapfile).read(), re.M)
                   if n.startswith('_') and not re.match(r'_\d+_DS_$', n)})      # globals only, not local labels
    return [(n, a, syms[i + 1][0] if i + 1 < len(syms) else a + 1) for i, (a, n) in enumerate(syms)]


def main():
    fails = crossings = 0
    for n in range(40, 176, 3):          # sw, sw2 (with their jump tables) and tab each cross 0x100 in this window
        src = SRC.replace('PADDING', ' '.join(['__asm nop __endasm;'] * n))
        with tempfile.TemporaryDirectory(dir=os.path.dirname(os.path.abspath(__file__)), prefix='fmdtest_') as wd:
            words, out = D.build_open(src, wd)
            if words is None:
                print(f'pad {n}: BUILD FAILED\n{out}'); fails += 1; continue
            cross = [s for s, a, e in spans(os.path.join(wd, 'out', 'build', 't.pic14.map'))
                     if s in ('_sw', '_sw2', '_tab') and a < 0x100 < e]
            why, log, cyc = D.run(words)
            ok = log == [0xFF]
            crossings += bool(cross)
            fails += not ok
            print(f'pad {n:3d}: {"ok  " if ok else "FAIL"} {why:8s} log={log} straddling 0x100: {",".join(cross) or "-"}')
    print(f'{crossings} placements straddled 0x100')
    if crossings == 0:
        print('NO placement straddled the boundary: the test did not test anything'); fails += 1
    print('ALL PASS' if not fails else f'{fails} FAILURES')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
