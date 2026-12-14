"""End-to-end test of the programmer without hardware: tools/fmdprog.py (host) + fmdprog_core.h
(firmware engine) + tests/prog_sim/target_sim.c (pin-level FT60F01X model), built and run in WSL.

usage: python tests/prog_sim/test_prog.py
"""
import os, subprocess, sys
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import fmdprog

WSL = ['wsl', '-d', os.environ.get('FMD_WSL', 'Ubuntu-24.04'), '--cd',
       '/mnt/' + ROOT[0].lower() + ROOT[2:].replace('\\', '/'), '--']
ENV = dict(os.environ, MSYS_NO_PATHCONV='1')


def build():
    r = subprocess.run(WSL + ['gcc', '-O1', '-Wall', '-Iprogrammer/firmware/fmdprog', '-o', 'tests/prog_sim/target_sim',
                              'tests/prog_sim/target_sim.c'], capture_output=True, text=True, env=ENV)
    if r.returncode:
        sys.exit('build failed:\n' + r.stderr)


class Proc:
    """stream wrapper around the simulator process (write / readline)."""
    def __init__(self, *args):
        self.p = subprocess.Popen(WSL + ['tests/prog_sim/target_sim', *args], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=ENV)

    def write(self, b):
        self.p.stdin.write(b); self.p.stdin.flush()

    def readline(self):
        return self.p.stdout.readline()

    def close(self):
        self.p.stdin.close()
        err = self.p.stderr.read().decode()
        return self.p.wait(), err


def pattern(i):
    return (i * 0x1235 + 0x0101) & 0x3FFF


def checksum_cases():
    """IDE "ROM Checksum" ground truth from HEX files FMD's IDE built (FT60F01X, default options)."""
    tail = {0: 0x118A, 1: 0x3804, 4: 0x1283, 5: 0x0143, 6: 0x0142}
    return [   # {address: word} flash image, checksum the IDE stored (UCFG0..2 low bytes D6 FB F3 in all)
        ({**tail, 7: 0x3807}, 0xF1C8),
        ({**tail, 7: 0x1A83, 8: 0x0105, 9: 0x2A55, 10: 0x1283, 11: 0x0185, 12: 0x380C}, 0xEDD4),
        ({**tail, 7: 0x1A83, 8: 0x0105, 9: 0x2A56, 10: 0x1283, 11: 0x0185, 12: 0x380C}, 0xEDD5),
        ({0: 0x118A, 1: 0x3805, 4: 0x0009, 5: 0x1283, 6: 0x0140, 7: 0x0141, 8: 0x0004}, 0xF055),
    ]


def main():
    build()
    fails = 0

    def check(name, cond, detail=''):
        nonlocal fails
        print(f'{"PASS" if cond else "FAIL"}  {name} {detail}')
        fails += not cond

    # 1) read flash, config and ID areas from a pre-programmed target
    s = Proc()
    p = fmdprog.Programmer(stream=s)
    ident = p.run('?', raw=True)
    check('identify', ident.startswith('fmdprog'), ident)
    p.enter()
    ws = p.read_words(64)
    check('read 64 words', ws == [pattern(i) for i in range(64)], f'first {ws[:4]}')
    ws = p.read_words(4, start=0x100)
    check('read with start offset', ws == [pattern(0x100 + i) for i in range(4)])
    cf = p.read_config(4)
    check('read UCFG area (mode 0x21)', cf == [0x0FD6, 0x00FB, 0x05F3, 0x05FF], f'{[hex(x) for x in cf]}')
    idw = p.read_area(0x2010, 16)
    check('read ID/calibration area (mode 0x25)', idw[6] == 0x0101, f'0x2016={idw[6]:#06x}')
    ee = p.read_eeprom()
    check('read EEPROM (mode 0x23, 256 bytes)', ee == [(i * 7 + 1) & 0xFF for i in range(256)], f'first {ee[:4]}')
    ee = p.read_eeprom(0xF0, 4)
    check('read EEPROM with start', ee == [(i * 7 + 1) & 0xFF for i in range(0xF0, 0xF4)])
    p.leave()
    rc, err = s.close()
    check('no protocol errors', rc == 0, err.strip())

    # 2) full write on a blank target: erase flash + UCFG, program flash + UCFG, verify
    s = Proc('blank')
    p = fmdprog.Programmer(stream=s)
    image = [(0x2A00 | a) & 0x3FFF for a in range(40)]
    ucfg = [0x00D6, 0x00FB, 0x00F3, 0x00FF]
    p.enter()
    p.erase(0x30); p.erase(0x31)
    p.program_area(0, image)
    p.program_area(0x2000, ucfg)
    p.leave(); p.enter()
    ws = p.read_words(40)
    cf = p.read_config(4)
    p.leave()
    check('program + verify 40 flash words', ws == image, f'mismatch at {[a for a in range(40) if ws[a] != image[a]][:5]}')
    check('program + verify UCFG0..3', cf == ucfg, f'{[hex(x) for x in cf]}')
    rc, err = s.close()
    check('no protocol errors, calibration untouched', rc == 0, err.strip())

    # 3) the tool refuses dangerous operations
    try:
        fmdprog.Programmer.erase(None, 0x3F); refused = False
    except ValueError:
        refused = True
    check('refuses chip erase 0x3F', refused)
    for k, (flash, cs) in enumerate(checksum_cases()):
        got = fmdprog.ide_checksum(flash, [0xD6, 0xFB, 0xF3])
        check(f'IDE checksum sample {k + 1}', got == cs, f'{got:04X} != {cs:04X}')

    # 4) a late key (no power glitch) must NOT enter programming mode
    s = Proc()
    p = fmdprog.Programmer(stream=s)
    p.run('P0;M100;P1;M20;K16,1CA3;M80')
    ws = p.read_words(4)
    p.leave()
    check('late key is rejected', ws != [pattern(i) for i in range(4)], f'{ws}')
    s.close()

    print('ALL PASS' if not fails else f'{fails} FAILED')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
