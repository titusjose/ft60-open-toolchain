"""On-chip hardware tests through the open programmer (ESP32-S3 / Nano / CH32X033 running fmdprog firmware).

Each test builds a program from examples/hwtest, writes it to the FT60F011A, powers the chip from the
programmer so it runs, then reads the results the program left in the data EEPROM:

  eeprom    ee_test.c: EEPROM write/read, boot counter across 3 power cycles, 32-byte pattern
  eecheck   no write/run: re-check the ee_test pattern (retention, e.g. after a day unpowered)
  sleep     sleep_wdt.c: SLEEP + software watchdog wake-up; measures the WDT period, checks /TO /PD
  selftest  selftest_a/b/c.c: arithmetic + control flow + interrupt; compared byte by byte with
            tools/fmdsim.py running the same HEX and with known-good values
  all       eeprom, sleep, selftest

usage: python tests/hw/hwtest.py --port COM4 {eeprom,eecheck,sleep,selftest,all} [--no-build]
       python tests/hw/hwtest.py --dap all          (CMSIS-DAP probe: DAPLink, WCH-LinkE in DAP mode)
PA0/PA1 stay connected to the programmer; only PA2 (LED) is driven by the test programs.
"""
import argparse, os, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import fmdprog
from fmdconv import read_ihex
from fmdsim import FMDSim

SRC = os.path.join(ROOT, 'examples', 'hwtest')
OUT = os.path.join(SRC, 'out')

# Known-good results (checked against C semantics computed in Python), EEPROM from base + 2.
GOLDEN = {
    'selftest_a': (0x80, bytes.fromhex('78 1C 04 F2 FE E7 40 44 70 D7 96 01 3E 00 7B FE D1 FF 90 C0 5A F1 00 6A AF 11')),
    'selftest_b': (0xC0, bytes.fromhex('B1 F1 04 00 97 27 00 00 00 E8 5B 2D D1 C9 FF FF D0 FF FF FF 11 6B 73 F9 AC 68'
                                       '24 00 00 F0 AC 68 4B 69 FF FF 78 7E 9F 00 C1 D9 CB ED 17')),
    'selftest_c': (0xA0, bytes.fromhex('5D F6 67 D2 E7 5F 11')),
}


def to_wsl(p):
    p = os.path.abspath(p).replace('\\', '/')
    return f'/mnt/{p[0].lower()}{p[2:]}'


def build(name):
    rel_out = f'examples/hwtest/out/{name}'
    rel_src = f'examples/hwtest/{name}.c'
    if os.environ.get('FMD_RUNNER') == 'docker':
        cmd = ['docker', 'run', '--rm', '--user', os.environ.get('FMD_DOCKER_USER', '1000:1000'), '-v', f'{ROOT}:/work',
               '-w', '/work', os.environ.get('FMD_IMAGE', 'ft60cc'), 'bash', 'scripts/ft60cc.sh', '-o', rel_out, rel_src]
    else:
        cmd = ['wsl', '-d', os.environ.get('FMD_WSL', 'Ubuntu-24.04'), '--cd', to_wsl(ROOT), '--',
               'bash', 'scripts/ft60cc.sh', '-o', rel_out, rel_src]
    r = subprocess.run(cmd, capture_output=True, text=True, env=dict(os.environ, MSYS_NO_PATHCONV='1'))
    if r.returncode:
        sys.exit(f'build of {name} failed:\n{r.stdout}{r.stderr}')
    print(f'  built {name}: {r.stdout.strip().splitlines()[0]}')
    return os.path.join(OUT, name + '.hex')


class Chip:
    def __init__(self, args):
        self.p = fmdprog.open_programmer(args)

    def write(self, hexfile):
        self.p.enter()
        try:
            ok = fmdprog.write_hex(self.p, hexfile, log=lambda s: print('  ' + s))
        finally:
            self.p.leave()
        if not ok:
            sys.exit('  write/verify failed: stopping')

    def run(self, seconds):
        """Power the chip from the programmer so the program runs, then switch it off."""
        self.p.run('P1')
        time.sleep(seconds)
        self.p.run('P0')
        time.sleep(0.2)

    def eeprom(self, start, n):
        self.p.enter()
        try:
            return self.p.read_eeprom(start, n)
        finally:
            self.p.leave()


def hexs(b):
    return ' '.join(f'{x:02X}' for x in b)


def pattern_ok(ee):
    return ee[1] == 0x5A and ee[0x10:0x30] == [(i * 37 + 11) & 0xFF for i in range(32)]


def t_eeprom(chip, args):
    print('== eeprom: EEPROM write/read and boot counter over 3 power cycles')
    hexfile = os.path.join(OUT, 'ee_test.hex') if args.no_build else build('ee_test')
    chip.write(hexfile)
    prev = chip.eeprom(0, 0x30)
    print(f'  before: count={prev[0]:02X} magic={prev[1]:02X} done={prev[2]:02X}')
    fails = 0
    for k in range(1, 4):
        chip.run(2.0)
        ee = chip.eeprom(0, 0x30)
        want = (prev[0] + 1) & 0xFF
        ok = ee[2] == 0xC3 and ee[0] == want and pattern_ok(ee)
        print(f'  power cycle {k}: count={ee[0]:02X} (want {want:02X}) done={ee[2]:02X} pattern '
              f'{"OK" if pattern_ok(ee) else "BAD " + hexs(ee[0x10:0x30])}  {"PASS" if ok else "FAIL"}')
        fails += not ok
        prev = ee
    print('  LED: blinks (count mod 8) + 1 times after each power-up, then stays on')
    return fails


def t_eecheck(chip, args):
    print('== eecheck: ee_test data still in EEPROM (no write, no run)')
    ee = chip.eeprom(0, 0x30)
    ok = pattern_ok(ee) and ee[2] == 0xC3
    print(f'  count={ee[0]:02X} magic={ee[1]:02X} done={ee[2]:02X} pattern {"OK" if pattern_ok(ee) else "BAD"}  '
          f'{"PASS" if ok else "FAIL"}')
    return 0 if ok else 1


def t_sleep(chip, args):
    secs = 12.0
    print(f'== sleep: SLEEP + watchdog wake-up ({secs:.0f} s run; the LED toggles at each wake, ~1 s)')
    hexfile = os.path.join(OUT, 'sleep_wdt.hex') if args.no_build else build('sleep_wdt')
    chip.write(hexfile)
    chip.run(secs)
    wakes, st, done = chip.eeprom(0x40, 3)
    if done != 0xC3 or wakes == 0:
        print(f'  no wake-up recorded (wakes={wakes}, status={st:02X}, done={done:02X})  FAIL')
        return 1
    period = (secs - 0.13) / (wakes + 0.5)          # boot wait 131 ms; last period cut on average in half
    ok_period = 0.80 <= period / 1.024 <= 1.20
    print(f'  {wakes} wakes in {secs:.0f} s: WDT period ~{period:.2f} s (nominal 1.02 s = 32768 / 32 kHz)  '
          f'{"PASS" if ok_period else "CHECK"}')
    print(f'  STATUS after wake: /TO={st >> 4 & 1} /PD={st >> 3 & 1} (PIC semantics predict 0 0 for a WDT wake '
          f'from sleep)  {"PASS" if st == 0 else "NOTE"}')
    return 0 if ok_period else 1


def t_selftest(chip, args):
    print('== selftest: arithmetic, control flow and interrupt on silicon vs simulator')
    fails = 0
    for name, (base, golden) in GOLDEN.items():
        hexfile = os.path.join(OUT, name + '.hex') if args.no_build else build(name)
        sim = FMDSim(read_ihex(hexfile))
        why = sim.run(20_000_000)
        n = sim.eeprom[base + 1]
        expect = bytes(sim.eeprom[base + 2:base + 2 + n])
        if why != 'loop' or sim.eeprom[base] != 0xA5 or expect != golden:
            print(f'  {name}: simulator disagrees with the known-good values ({why}): {hexs(expect)}  FAIL')
            fails += 1
            continue
        chip.write(hexfile)
        chip.run(2.0)
        got = chip.eeprom(base, 2 + n)
        if got[0] != 0xA5:
            print(f'  {name}: did not finish (marker {got[0]:02X}; a hang in the interrupt wait leaves it unset)  FAIL')
            fails += 1
            continue
        bad = [i for i in range(n) if got[2 + i] != expect[i]]
        print(f'  {name}: {n} bytes, {"all match" if not bad else f"{len(bad)} differ"}  {"PASS" if not bad else "FAIL"}')
        if bad:
            print(f'    chip: {hexs(got[2:])}\n    sim:  {hexs(expect)}')
        fails += bool(bad)
    return fails


TESTS = {'eeprom': t_eeprom, 'eecheck': t_eecheck, 'sleep': t_sleep, 'selftest': t_selftest}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    fmdprog.add_connection_args(ap)
    ap.add_argument('test', choices=list(TESTS) + ['all'])
    ap.add_argument('--no-build', action='store_true', help='use the HEX files already in examples/hwtest/out')
    args = ap.parse_args()
    chip = Chip(args)
    names = ['eeprom', 'sleep', 'selftest'] if args.test == 'all' else [args.test]
    fails = sum(TESTS[n](chip, args) for n in names)
    print('ALL PASS' if not fails else f'{fails} FAILURES')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
