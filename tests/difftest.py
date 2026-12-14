"""Differential tests: compile the same C programs with
   (a) the vendor FMDCC toolchain, and (b) the open pipeline (scripts/ft60cc.sh),
run both on tools/fmdsim.py, and compare against expected values computed in Python.

Each program reports failing check ids through LOG() and ends with LOG(0xFF); SLEEP.

usage: python tests/difftest.py [--seed N] [--only open|vendor] [--keep]
"""
import argparse, os, random, re, subprocess, sys, tempfile, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
from fmdsim import FMDSim
from fmdconv import read_ihex
import fmd_vendor

PRELUDE = r'''
#ifdef __SDCC
#include <ft60f01x.h>
#define HALT() __asm sleep __endasm
#define ISR_FN void isr(void) __interrupt(0)
#else
#include "syscfg.h"
#include "FT60F01X.h"
#define HALT() __asm__("sleep")
#define ISR_FN void interrupt ISR(void)
#endif
#include <stdint.h>
#define LOG(x) (SOSCPRL = (x))
'''

OPEN_ONLY = {'fnptr': 'vendor backend crashes on indirect calls'}

TYPES = {  # name: (bits, signed)
    'uint8_t': (8, False), 'int8_t': (8, True), 'uint16_t': (16, False),
    'int16_t': (16, True), 'uint32_t': (32, False), 'int32_t': (32, True),
}


def wrap(v, bits, signed):
    v &= (1 << bits) - 1
    if signed and v >> (bits - 1):
        v -= 1 << bits
    return v


def promoted(T):
    bits, signed = TYPES[T]
    return (16, True) if bits < 16 else (bits, signed)   # int is 16-bit on both compilers


def c_eval(T, a, b, op):
    """Evaluate (T)(a op b) with C semantics for a 16-bit-int target. None = UB/skip."""
    pb, ps = promoted(T)
    if op in '/%' and b == 0:
        return None
    if op == '+': r = a + b
    elif op == '-': r = a - b
    elif op == '*': r = a * b
    elif op == '/': r = abs(a) // abs(b) * (1 if (a < 0) == (b < 0) else -1)
    elif op == '%': r = a - b * (abs(a) // abs(b) * (1 if (a < 0) == (b < 0) else -1))
    elif op == '&': r = a & b
    elif op == '|': r = a | b
    elif op == '^': r = a ^ b
    elif op == '<<':
        if b >= pb or (ps and (a < 0)): return None
        r = a << b
    elif op == '>>':
        if b >= pb: return None
        r = a >> b
    elif op == '<': return int(a < b)
    elif op == '>=': return int(a >= b)
    elif op == '==': return int(a == b)
    else: raise ValueError(op)
    if ps and wrap(r, pb, True) != r:
        return None                                       # signed overflow: UB
    return wrap(wrap(r, pb, ps), *TYPES[T])


def rand_val(rng, T):
    bits, signed = TYPES[T]
    v = rng.choice([0, 1, 2, 3, 7, (1 << bits) - 1, 1 << (bits - 1), rng.getrandbits(bits), rng.getrandbits(bits),
                    rng.getrandbits(bits // 2)])
    return wrap(v, bits, signed)


def lit(v, T):
    bits, _ = TYPES[T]
    return f'({T})0x{v & ((1 << bits) - 1):X}UL'


def gen_arith(rng, T, ops, n):
    lines = [PRELUDE, f'volatile {T} va, vb, vr; volatile uint8_t vc;', 'void main(void) {']
    checks = []
    while len(checks) < n:
        op = rng.choice(ops)
        a = rand_val(rng, T)
        b = rng.randrange(0, TYPES[T][0]) if op in ('<<', '>>') else rand_val(rng, T)
        e = c_eval(T, a, b, op)
        if e is None:
            continue
        i = len(checks) + 1
        checks.append(f'{a} {op} {b} = {e}')
        if op in ('<', '>=', '=='):
            lines.append(f'  va = {lit(a, T)}; vb = {lit(b, T)}; vc = (va {op} vb); if (vc != {e}) LOG({i});')
        else:
            lines.append(f'  va = {lit(a, T)}; vb = {lit(b, T)}; vr = va {op} vb; if (vr != {lit(e, T)}) LOG({i});')
    lines += ['  LOG(0xFF);', '  HALT();', '  for (;;) ;', '}']
    return '\n'.join(lines) + '\n', checks


MISC = PRELUDE + r'''
typedef struct { uint8_t a; uint16_t b; int8_t c; } S;
volatile uint8_t sel;
uint8_t arr[6];
S s;
const uint8_t table[8] = { 3, 1, 4, 1, 5, 9, 2, 6 };

static uint8_t sw(uint8_t x) {
  switch (x) {
    case 0: return 10; case 1: return 20; case 2: return 30; case 3: return 40;
    case 4: return 50; case 5: return 60; case 6: return 70; default: return 99;
  }
}
static uint16_t sum4(uint8_t a, uint16_t b, uint8_t c, uint16_t d) { return a + b + c + d; }
static void fill(uint8_t *p, uint8_t n, uint8_t v) { while (n--) *p++ = v++; }

void main(void) {
  uint8_t i, acc = 0;
  for (i = 0; i < 8; i++) { sel = i; if (sw(sel) != (i < 7 ? 10 * (i + 1) : 99)) LOG(1); }
  for (i = 0; i < 8; i++) { sel = i; acc += table[sel]; }
  if (acc != 31) LOG(2);
  if (sum4(200, 1000, 55, 40000u) != 41255u) LOG(3);
  fill(arr, 6, 7);
  if (arr[0] != 7 || arr[5] != 12) LOG(4);
  s.a = 5; s.b = 0x1234; s.c = -3;
  if (s.a + s.c != 2 || (s.b >> 8) != 0x12) LOG(5);
  { uint8_t *p = &s.a; if (*p != 5) LOG(6); }
  sel = 0x5A; if (((sel & 0x0F) | (sel << 4)) != 0x5AA) LOG(7);
  { int8_t x = -100; sel = 3; if ((int16_t)x * sel != -300) LOG(8); }
  LOG(0xFF);
  HALT();
  for (;;) ;
}
'''


EEPROM = PRELUDE + r'''
#ifdef __SDCC
#include <eeprom.h>
#else
static void eeprom_write(unsigned char a, unsigned char d) {
  GIE = 0; while (GIE) ;
  EEADR = a; EEDAT = d; EECON1 |= 0x34; WR = 1; while (WR) ;
  GIE = 1;
}
static unsigned char eeprom_read(unsigned char a) { EEADR = a; RD = 1; return EEDAT; }
static void eeprom_init(void) { eeprom_write(0xFF, 0xAA); eeprom_write(0xFF, 0xAA); }
#endif
void main(void) {
  uint8_t i;
  eeprom_init();
  for (i = 0; i < 4; i++) eeprom_write(0x10 + i, 0x31 * (i + 1));
  if (eeprom_read(0x10) != 0x31) LOG(1);
  if (eeprom_read(0x13) != 0xC4) LOG(2);
  if (eeprom_read(0xFF) != 0xAA) LOG(3);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
'''

# Function pointers without parameters (SDCC's pic14 port drops arguments of indirect calls;
# tools/peephole.py rejects address-taken functions that have parameters). Open only: the vendor
# compiler (clang 3.7 FMD16 backend) crashes on any indirect call ("Cannot select ... FMD16ISD::CALL").
FNPTR = PRELUDE + r'''
volatile uint8_t x = 100, y = 7;
uint8_t fa, fb, fr;
void f_add(void) { fr = fa + fb; }
void f_sub(void) { fr = fa - fb; }
void f_xor(void) { fr = fa ^ fb; }
uint8_t f_get(void) { return fa ^ 0x55; }
void (*const ops[3])(void) = {f_add, f_sub, f_xor};
void main(void) {
  uint8_t i, acc = 0;
  uint8_t (*g)(void) = f_get;
  void (*h)(void);
  fa = x; fb = y;
  for (i = 0; i < 3; i++) { ops[i](); acc = acc * 3 + fr; }
  if (acc != (uint8_t)((107 * 3 + 93) * 3 + 99)) LOG(1);
  if (g() != 0x31) LOG(2);
  if (y == 7) h = f_sub; else h = f_add;      /* vendor clang 3.7 crashes on ?: with fn pointers */
  h();
  if (fr != 93) LOG(3);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
'''

INTERRUPTS = PRELUDE + r"""
volatile uint8_t ticks;
volatile uint16_t isr_acc;
volatile uint16_t va, vb;
ISR_FN {
  if (T0IF) {
    T0IF = 0;
    ticks++;
    isr_acc = isr_acc * 3 + ticks;          /* ISR uses the multiply helper too */
  }
}
void main(void) {
  uint8_t i, bad = 0;
  uint16_t v, k;
  OPTION = 0x00;                            /* Timer0 on instruction clock, prescaler 1:2 */
  T0IE = 1;
  GIE = 1;
  va = 1234; vb = 57;
  for (i = 0; i < 40; i++) {                /* main-line mul/div while interrupts hit */
    if ((uint16_t)(va * vb) != 4802u) bad = 1;
    if ((uint16_t)(va / vb) != 21u) bad = 1;
    if ((uint16_t)(va % vb) != 37u) bad = 1;
  }
  while (ticks < 6) ;
  GIE = 0;
  if (bad) LOG(1);
  v = 0;
  for (k = 1; k <= ticks; k++) v = v * 3 + k;
  if (v != isr_acc) LOG(2);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""

POINTERS = PRELUDE + r"""
const uint8_t  rom8[4]  = { 0x11, 0x22, 0x33, 0x44 };
const uint16_t rom16[3] = { 0x1234, 0xBEEF, 0x0F0F };
const uint32_t rom32[2] = { 0x89ABCDEFUL, 0x01020304UL };
uint8_t  ram8[4];
uint16_t ram16[3];
uint32_t ram32[2];
const uint8_t *ptrs[2];
volatile uint8_t sel;
static uint8_t  get8(const uint8_t *p, uint8_t i)   { return p[i]; }
static uint16_t get16(const uint16_t *p, uint8_t i) { return p[i]; }
static uint32_t get32(const uint32_t *p, uint8_t i) { return p[i]; }
static const uint8_t *getp(const uint8_t * const *pp, uint8_t i) { return pp[i]; }
static void put8(uint8_t *p, uint8_t i, uint8_t v)    { p[i] = v; }
static void put16(uint16_t *p, uint8_t i, uint16_t v) { p[i] = v; }
static void put32(uint32_t *p, uint8_t i, uint32_t v) { p[i] = v; }
void main(void) {
  sel = 2;
  if (get8(rom8, sel) != 0x33) LOG(1);
  put8(ram8, sel, 0x5C);
  if (get8(ram8, sel) != 0x5C) LOG(2);
  sel = 1;
  if (get16(rom16, sel) != 0xBEEF) LOG(3);
  put16(ram16, sel, 0xCAFE);
  if (get16(ram16, sel) != 0xCAFE || ram16[1] != 0xCAFE) LOG(4);
  sel = 0;
  if (get32(rom32, sel) != 0x89ABCDEFUL) LOG(5);
  put32(ram32, 1, 0x13579BDFUL);
  if (get32(ram32, 1) != 0x13579BDFUL) LOG(6);
  ptrs[0] = rom8; ptrs[1] = ram8;
  if (getp(ptrs, 0)[3] != 0x44) LOG(7);
  if (getp(ptrs, 1)[2] != 0x5C) LOG(8);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""

INIT = PRELUDE + r'''
uint8_t a = 5;
uint16_t b = 0x1234;
uint8_t arr[3] = { 7, 8, 9 };
uint8_t z;
uint16_t z2;
void main(void) {
  if (a != 5) LOG(1);
  if (b != 0x1234) LOG(2);
  if (arr[0] != 7 || arr[1] != 8 || arr[2] != 9) LOG(3);
  if (z != 0 || z2 != 0) LOG(4);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
'''


BENCH_DIGITS = PRELUDE + r"""
volatile uint16_t v;
uint8_t d[5];
void main(void) {
  uint8_t i; uint16_t x;
  v = 54321; x = v;
  for (i = 0; i < 5; i++) { d[4 - i] = x % 10; x /= 10; }
  if (d[0] != 5 || d[1] != 4 || d[2] != 3 || d[3] != 2 || d[4] != 1) LOG(1);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""

BENCH_DIV32 = PRELUDE + r"""
volatile uint32_t t;
uint32_t q, r;
void main(void) {
  t = 123456789UL;
  q = t / 1000; r = t % 1000;
  if (q != 123456UL || r != 789) LOG(1);
  t = 3600000UL;
  q = t / 60;
  if (q != 60000UL) LOG(2);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""

BENCH_MAC = PRELUDE + r"""
volatile uint8_t k;
uint16_t acc;
void main(void) {
  uint8_t i;
  acc = 0; k = 37;
  for (i = 1; i <= 20; i++) acc += (uint16_t)k * i;
  if (acc != 7770) LOG(1);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""

CALLS = PRELUDE + r"""
volatile uint8_t in;
static uint8_t f1(uint8_t a) { uint8_t t1 = a + 1, t2 = a ^ 0x5A, t3 = t1 & t2; return t1 + t2 + t3; }
static uint8_t f2(uint8_t a) { uint8_t u = a - 3, w = a | 0x10, z = u ^ w; return u + w + z; }
static uint16_t f3(uint16_t a, uint8_t b) { uint16_t s = a + b; uint8_t j; for (j = 0; j < b; j++) s += j; return s; }
static uint8_t f4(uint8_t a) { uint8_t p = f1(a), q = f2(a); return p ^ q; }
static uint16_t f5(uint8_t a) { uint16_t m = f3(a, 4); uint8_t n = f4(a); return m + n; }
void main(void) {
  in = 9;
  if (f5(in) != EXPECT) LOG(1);
  LOG(0xFF);
  HALT();
  for (;;) ;
}
"""


def calls_expect(a):
    f1 = lambda a: (((a + 1) & 255) + (a ^ 0x5A) + (((a + 1) & 255) & (a ^ 0x5A))) & 255
    def f2(a):
        u, w = (a - 3) & 255, a | 0x10
        return (u + w + (u ^ w)) & 255
    f3 = lambda a, b: (a + b + sum(range(b))) & 0xFFFF
    f4 = lambda a: f1(a) ^ f2(a)
    return (f3(a, 4) + f4(a)) & 0xFFFF


def build_open(csrc, wd):
    c = os.path.join(wd, 't.c'); open(c, 'w', newline='\n').write(csrc)
    rel = os.path.relpath(wd, ROOT).replace('\\', '/')
    if os.environ.get('FMD_RUNNER') == 'docker':        # self-contained toolchain image (toolchain/Dockerfile)
        cmd = ['docker', 'run', '--rm', '--user', os.environ.get('FMD_DOCKER_USER', '1000:1000'), '-v', f'{ROOT}:/work', '-w', '/work', os.environ.get('FMD_IMAGE', 'ft60cc'),
               'bash', 'scripts/ft60cc.sh', '-o', f'{rel}/out/t', f'{rel}/t.c']
    else:
        cmd = ['wsl', '-d', os.environ.get('FMD_WSL', 'Ubuntu-24.04'), '--cd', to_wsl(ROOT), '--',
               'bash', 'scripts/ft60cc.sh', '-o', f'{rel}/out/t', f'{rel}/t.c']
    r = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, MSYS_NO_PATHCONV='1'))
    hexf = os.path.join(wd, 'out', 't.hex')
    if r.returncode or not os.path.exists(hexf):
        return None, r.stdout + r.stderr
    build_open.ram = open_ram(os.path.join(wd, 'out', 'build', 't.pic14.map'))
    return read_ihex(hexf), r.stdout


def open_ram(mapfile):
    """Bytes of GPR/shared RAM (0x40-0x7F) allocated by gplink."""
    import re
    used = 0
    for name, typ, addr, loc, size in re.findall(r'^\s*(\S+)\s+(udata|idata)\s+(0x[0-9a-f]+)\s+(\w+)\s+(0x[0-9a-f]+)',
                                                 open(mapfile).read(), re.M):
        if loc == 'data' and 0x40 <= int(addr, 16) < 0x80:
            used += int(size, 16)
    return used


def to_wsl(p):
    p = os.path.abspath(p).replace('\\', '/')
    return f'/mnt/{p[0].lower()}{p[2:]}'


def build_vendor(csrc, wd):
    asm, words, log = fmd_vendor.build(csrc, workdir=wd)
    errs = [l for l in log.splitlines() if 'error' in l.lower()]
    build_vendor.ram = fmd_vendor.ram_used(log)
    return (words or None), '\n'.join(errs)


def run(words):
    sim = FMDSim(words)
    why = sim.run(3_000_000)
    run.interrupts = sim.interrupts
    if sim.ee_violations:
        why = '; '.join(sorted(set(sim.ee_violations)))
    return why, sim.log, sim.cycles


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--only', choices=['open', 'vendor'])
    ap.add_argument('--keep', action='store_true')
    ap.add_argument('--filter', default='', help='regex on program names')
    ap.add_argument('--n', type=int, default=10, help='checks per arithmetic program')
    a = ap.parse_args()
    rng = random.Random(a.seed)
    progs = []
    for T in TYPES:
        progs.append((f'{T}-addsub-logic', *gen_arith(rng, T, ['+', '-', '&', '|', '^', '<', '>=', '=='], a.n)))
        for op in ('*', '/', '%'):
            progs.append((f'{T}-{ {"*": "mul", "/": "div", "%": "mod"}[op]}', *gen_arith(rng, T, [op], 3)))
        progs.append((f'{T}-shift', *gen_arith(rng, T, ['<<', '>>'], a.n)))
    progs.append(('bench-digits16', BENCH_DIGITS, ['digits']))
    progs.append(('bench-div32', BENCH_DIV32, ['div/mod 1000', 'div 60']))
    progs.append(('bench-mac16', BENCH_MAC, ['mac']))
    progs.append(('calls-ram', CALLS.replace('EXPECT', str(calls_expect(9)) + 'u'), ['call chain']))
    progs.append(('eeprom', EEPROM, ['write/read 0x10', 'write/read 0x13', 'init 0xAA']))
    progs.append(('fnptr', FNPTR, ['const table of fn pointers', 'returning fn pointer', 'selected fn pointer']))
    progs.append(('interrupts', INTERRUPTS, ['main mul/div under interrupts', 'isr result']))
    progs.append(('pointers', POINTERS, ['rom8', 'ram8', 'rom16', 'ram16', 'rom32', 'ram32', 'ptr->rom', 'ptr->ram']))
    progs.append(('init-data', INIT, ['init u8', 'init u16', 'init array', 'zeroed bss']))
    progs.append(('misc', MISC, ['switch', 'rom table', 'args', 'pointer fill', 'struct', 'ptr', 'bits', 'sign']))
    tmp = tempfile.mkdtemp(prefix='fmdtest_', dir=os.path.join(ROOT, 'tests'))
    total_fail = 0
    for name, src, checks in progs:
        if a.filter and not re.search(a.filter, name):
            continue
        row = [f'{name:24s}']
        for which, builder in (('vendor', build_vendor), ('open', build_open)):
            if a.only and a.only != which:
                continue
            if which == 'vendor' and name in OPEN_ONLY:
                row.append(f'vendor: n/a ({OPEN_ONLY[name]})')
                continue
            wd = os.path.join(tmp, f'{name}-{which}'); os.makedirs(wd)
            words, log = builder(src, wd)
            if words is None:
                row.append(f'{which}: BUILD FAIL'); total_fail += 1
                print(f'--- {name} {which} build log:\n{log[-1500:]}')
                continue
            why, out, cyc = run(words)
            ok = why == 'sleep' and out == [0xFF]
            size = len([x for x in words if x < 0x2000])
            if not ok:
                total_fail += 1
                bad = [checks[i - 1] for i in out if 0 < i <= len(checks)]
                row.append(f'{which}: FAIL ({why}; failed {bad or out})')
            else:
                ram = getattr(builder, 'ram', None)
                row.append(f'{which}: ok {size:4d}w {ram if ram is not None else "?":>3}B {cyc:6d}cy')
        print(' | '.join(row), flush=True)
    if not a.keep:
        shutil.rmtree(tmp, ignore_errors=True)
    print('ALL PASS' if total_fail == 0 else f'{total_fail} FAILURES')
    sys.exit(1 if total_fail else 0)


if __name__ == '__main__':
    main()
