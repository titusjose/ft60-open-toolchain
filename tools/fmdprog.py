"""fmdprog: host side of the open FMD programmer (firmware: programmer/firmware/fmdprog).

Protocol knowledge lives here as scripts for the firmware's primitive steps. Sources (docs/PROGRAMMER.md):
  [VEN] FMD's own FT60F01X programming driver (Update/DCData/FT60F01X.bin) disassembled together with
        the FMD-Link firmware (Update/Ver3in1/AppUpdateFMD3in1.bin): entry timing, frame formats,
        read/erase/program sequences, the per-area mode table (driver init 0x0800DC7E) and default
        timings (erase 50 ms, program 2 ms + 5 us). Consistent with socram's logic-analyzer capture [COM].
  [DS]  ICSPCLK = PA0, ICSPDAT = PA1, Fmax 6 MHz (datasheet Rev1.19 sec. 1.3).
Verified end-to-end against a pin-level target model (tests/prog_sim); not yet confirmed on silicon.

usage:
  python fmdprog.py --port COM5 ping                  # enter programming mode, read 8 flash words
  python fmdprog.py --port COM5 id                    # factory/ID area 0x2010-0x201F (read-only)
  python fmdprog.py --port COM5 config                # UCFG0-3 (+ IDE checksum nibbles)
  python fmdprog.py --port COM5 read [--words 1024] [-o dump.hex]
  python fmdprog.py --port COM5 compare app.hex       # which encoding does the flash hold?
  python fmdprog.py --port COM5 --experimental write app.hex [--ucfg 0xD6,0xFB,0xF3,0xFF]
  python fmdprog.py --port COM5 --experimental erase  # flash + UCFG only, never calibration
Instead of --port (fmdprog firmware on an ESP32/Arduino/CH32X033), --dap uses a stock CMSIS-DAP probe
(DAPLink, WCH-LinkE in DAP mode) through tools/dapprog.py; see docs/PROGRAMMER.md for the wiring:
  python fmdprog.py --dap ping          # --probe usb|hid|<name part> picks a probe; --dap-vdd/--dap-dat the wiring
"""
import argparse, os, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from fmdconv import read_ihex, write_ihex

# [VEN] 0x0800CA7C: VDD off >=100 ms, on, 20 ms, off 10 us, on, 22 us, key 0x1CA3 (16 bits LSB first), 80 ms.
# A<off_us>,<gap_us>,<key> runs the glitch + key with interrupts off (needed on USB boards).
ENTER = 'P0;M100;P1;M20;A10,22,1CA3;M80'

# [VEN] FT60F01X driver init 0x0800DC7E: mode byte = (operation << 4) | area.
#   operation 2 = read, 3 = write/erase-enable.  area -> word base address (0x0800DD7C table).
AREAS = {            # name: (read mode, write mode, base)
    'flash': (0x20, 0x30, 0x0000),
    'ucfg':  (0x21, 0x31, 0x2000),   # UCFG0..3 (+ checksum nibbles in bits 11..8)
    'fcfg':  (0x25, 0x35, 0x2010),   # factory calibration / IDs: never erase or write
    'a2020': (0x26, 0x36, 0x2020),
    'a2030': (0x29, 0x39, 0x2030),
    'a2040': (0x22, 0x32, 0x2040),
    'a2050': (0x2A, 0x3A, 0x2050),
}
ERASABLE = {0x30, 0x31, 0x32}       # [VEN] erase list; 0x3F (chip erase) is avoided: it may hit calibration
T_ERASE_MS = 50                      # [VEN] 5 x 10 ms default
T_PROG = 'M2;U5'                     # [VEN] 2 ms + 5 us default program pulse


def prep(x):
    """[VEN] 0x0800E510: mode(0x24); wr09(0x1A); wr08(x); cmd06. x=0 before program, 8 before erase."""
    return f'W0A,24;W09,1A;W08,{x:02X};X06'


def area_of(addr):
    for name, (rd, wr, base) in AREAS.items():
        if base <= addr < base + (0x400 if name == 'flash' else 0x10):
            return name, rd, wr, base
    raise ValueError(f'address {addr:#x} is not in a known area')


# Defaults when a HEX has no config block: what FMD's IDE wrote for an FT60F01X project with
# default options (user's heloo.hex): WDT off, no read protection, PA3 I/O, LVR off.
DEFAULT_UCFG = [0x00D6, 0x00FB, 0x00F3, 0x00FF]


class Programmer:
    def __init__(self, port=None, baud=115200, edge='r', half_us=5, verbose=False, stream=None):
        """port: serial port of the fmdprog firmware; or stream: any object with write()/readline()
        (tests/prog_sim, or dapprog.DapEngine for CMSIS-DAP probes)."""
        self.verbose = verbose
        if stream is not None:                          # tests: any object with write()/readline()
            self.s = stream
        else:
            import serial                               # pip install pyserial
            self.s = serial.Serial(port, baud, timeout=5)
            time.sleep(2.0)                             # Arduino boards reset when the port opens
            self.s.reset_input_buffer()
        self.run(f'T{half_us}')

    def run(self, script, raw=False):
        if self.verbose:
            print('>>', script, file=sys.stderr)
        self.s.write(script.encode() + b'\n')
        resp = self.s.readline().decode(errors='replace').strip()
        while resp.startswith('fmdprog') and resp.endswith('ready'):   # banner after reset
            resp = self.s.readline().decode(errors='replace').strip()
        if self.verbose:
            print('<<', resp, file=sys.stderr)
        if not resp.startswith('OK'):
            raise RuntimeError(f'programmer: {resp or "no reply"} (script: {script[:60]})')
        if raw:
            return resp[2:].strip()
        return [int(x, 16) for x in resp.split()[1:]]

    def enter(self):
        self.run(ENTER)

    def leave(self):
        self.run('P0')

    def _read_seq(self, n):
        return self.run_steps(['Q'] * n)

    def read_words(self, n, start=0):
        """[VEN] 0x0800DFFC: mode(0x20); cmd04; cmd05 x start; {0D; 0C; 05}*"""
        self.run(f'W0A,20;X04;I{start}')
        return self._read_seq(n)

    def read_area(self, addr, n):
        """[VEN] 0x0800E30C: cmd04; mode(0x56); mode(read); cmd04; cmd05 x (addr-base); {0D; 0C; 05}*"""
        name, rd, wr, base = area_of(addr)
        if name == 'flash':
            return self.read_words(n, addr)
        self.run(f'X04;W0A,56;W0A,{rd:02X};X04;I{addr - base}')
        return self._read_seq(n)

    def read_config(self, n=8):
        return self.read_area(0x2000, n)

    def read_eeprom(self, start=0, n=256):
        """[VEN] 0x0800E068: mode(0x23); per byte: wr09(addr); cmd01; read 0C (8 bits)"""
        self.run('W0A,23')
        return self.run_steps([f'W09,{a & 0xFF:02X};X01;R0C' for a in range(start, start + n)])

    def erase(self, mode=0x30):
        """[VEN] 0x0800CD04: mode(0x20); prep(8); cmd04; mode(erase); cmd02; wait; cmd07"""
        if mode not in ERASABLE:
            raise ValueError(f'refusing to erase with mode {mode:#x}')
        self.run(f'W0A,20;{prep(8)};X04;W0A,{mode:02X};X02;M{T_ERASE_MS};X07')

    def program_area(self, addr, words):
        """[VEN] 0x0800E87C: cmd04; mode(0x56); mode(0x20); prep(0); cmd04; cmd05 x (addr-base);
        per word: mode(write); wr09(bits 13..7); wr08(bits 6..0); cmd01; cmd06; pulse; cmd07; cmd05"""
        name, rd, wr, base = area_of(addr)
        if name == 'fcfg':
            raise ValueError('refusing to write the factory calibration area')
        self.run(f'X04;W0A,56;W0A,20;{prep(0)};X04;I{addr - base}')
        self.run_steps([f'W0A,{wr:02X};W09,{(w >> 7) & 0x7F:02X};W08,{w & 0x7F:02X};X01;X06;{T_PROG};X07;X05'
                        for w in words])

    MAX_LINE = 250                                   # firmware line buffer is 299 characters

    def run_steps(self, steps):
        """Run step groups, packing as many as fit in one script line."""
        out, line = [], ''
        for st in steps:
            if line and len(line) + 1 + len(st) > self.MAX_LINE:
                out += self.run(line); line = ''
            line = f'{line};{st}' if line else st
        if line:
            out += self.run(line)
        return out

    def program(self, words):
        """compatibility: program a {addr: word} flash image from address 0"""
        n = max(words) + 1
        self.program_area(0, [words.get(a, 0x3FFF) for a in range(n)])


def write_hex(p, path, ucfg_override=None, verify=True, log=print):
    """Erase flash + UCFG, program a HEX file, verify. Call in programming mode. Returns True if verified."""
    img = flash_words(path)
    ucfg = ucfg_words(path, ucfg_override)
    p.erase(0x30)
    p.erase(0x31)
    n = max(img) + 1
    p.program_area(0, [img.get(k, 0x3FFF) for k in range(n)])
    p.program_area(0x2000, ucfg)
    log(f'programmed {len(img)} flash words, UCFG {" ".join(f"{x:04X}" for x in ucfg)}')
    if not verify:
        return True
    p.leave(); p.enter()
    ws = p.read_words(n)
    bad = [k for k, v in img.items() if ws[k] != v]
    cf = p.read_config(4)
    log('flash verify OK' if not bad else f'flash verify FAILED at {len(bad)} words, first {bad[0]:#05x}')
    log('UCFG verify OK' if cf == ucfg else f'UCFG verify FAILED: read {[hex(x) for x in cf]}')
    return not bad and cf == ucfg


def ide_checksum(flash, ucfg):
    """FMD IDE "ROM Checksum" for FT60F01X (FMDIDE.exe 0x009CD450; matches 6 IDE-built HEX files):
    16-bit sum of the low and high bytes of flash words 0x000-0x3FC (blank = 0x3FFF), plus the low bytes of
    UCFG0..2. The IDE stores it one nibble per word in bits 11..8 of UCFG0..3 (most significant first)."""
    s = sum((flash.get(a, 0x3FFF) & 0xFF) + (flash.get(a, 0x3FFF) >> 8) for a in range(0x3FD))
    return (s + sum(u & 0xFF for u in ucfg[:3])) & 0xFFFF


def with_checksum(flash, ucfg):
    """UCFG0..3 with the IDE checksum nibbles put in bits 11..8, as FMD's IDE writes them."""
    cs = ide_checksum(flash, ucfg)
    return [(u & 0x30FF) | (((cs >> (12 - 4 * i)) & 0xF) << 8) for i, u in enumerate(ucfg[:4])]


def flash_words(path):
    return {a: w for a, w in read_ihex(path).items() if a < 0x400}


def ucfg_words(path, override=None):
    """UCFG0..3 to write: --ucfg override, else the HEX config block (FMD IDE HEX: 0x2000..0x2003; kept as
    given), else the IDE's FT60F01X defaults. Overrides and defaults get the IDE checksum nibbles."""
    w = read_ihex(path)
    flash = {a: v for a, v in w.items() if a < 0x400}
    if override:
        return with_checksum(flash, [int(x, 0) & 0x3FFF for x in override.split(',')])
    if all(0x2000 + i in w for i in range(4)):
        return [w[0x2000 + i] & 0x3FFF for i in range(4)]
    return with_checksum(flash, DEFAULT_UCFG)


def add_connection_args(ap):
    """--port (fmdprog firmware on a serial port) or --dap (CMSIS-DAP probe); see open_programmer."""
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument('--port', help='serial port of the fmdprog firmware (ESP32-S3, Arduino, CH32X033)')
    g.add_argument('--dap', action='store_true', help='use a CMSIS-DAP probe (DAPLink, WCH-LinkE in DAP mode)')
    ap.add_argument('--probe', default='auto', help='which CMSIS-DAP probe: auto, usb (v2), hid (v1) or part of its name')
    ap.add_argument('--dap-vdd', default='swdio', choices=['swdio', 'nreset', 'tdi', 'uart'],
                    help='probe pin that powers the chip (default swdio; uart = the probe\'s UART TX, for the WCH-LinkE)')
    ap.add_argument('--dap-dat', default=None, choices=['nreset', 'swdio'],
                    help='probe pin wired to ICSPDAT (default nreset; swdio with --dap-vdd nreset/uart)')
    ap.add_argument('--dap-uart', default=None, help='serial port of the probe\'s UART for --dap-vdd uart (default: found by USB ID)')


def open_programmer(a, half_us=5, verbose=False):
    if a.dap:
        import dapprog
        try:
            dat = a.dap_dat or ('swdio' if a.dap_vdd in ('uart', 'nreset') else 'nreset')
            eng = dapprog.open_engine(a.probe, vdd=a.dap_vdd, dat=dat, uart=a.dap_uart)
        except dapprog.DapError as e:
            sys.exit(f'CMSIS-DAP: {e}')
        return Programmer(stream=eng, half_us=half_us, verbose=verbose)
    return Programmer(a.port, half_us=half_us, verbose=verbose)


def show(base, ws):
    for i in range(0, len(ws), 8):
        print(f'{base + i:04X}: ' + ' '.join(f'{x:04X}' for x in ws[i:i + 8]))


def probe(p):
    """Read-only sweep of the entry sequence (VDD off-pulse, gap before the key, power-up wait) and the
    half bit time. Any answer other than all-0000 means the chip drives ICSPDAT."""
    hits = 0
    for half in (5, 50):
        for off_us in (10, 100, 1000, 20000):
            for gap_us in (22, 5, 100, 1000, 5000):
                p.run(f'T{half}')
                p.run(f'P0;M100;P1;M20;A{off_us},{gap_us},1CA3;M80')
                cfg = p.read_config(4)
                fl = p.read_words(4)
                ok = any(cfg + fl)
                hits += ok
                print(f'half={half:<3} off={off_us:<6} gap={gap_us:<5}  ucfg ' + ' '.join(f'{x:04X}' for x in cfg)
                      + '  flash ' + ' '.join(f'{x:04X}' for x in fl) + ('   <== answers' if ok else ''))
                p.leave()
    print(f'{hits} combinations answered' if hits else
          'no combination answered: check the data/clock wiring (pin 3 = data, pin 5 = clock) and run the R0D read test')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    add_connection_args(ap)
    ap.add_argument('--half-us', type=int, default=5)
    ap.add_argument('--experimental', action='store_true', help='allow erase/write (not yet confirmed on silicon)')
    ap.add_argument('-v', '--verbose', action='store_true')
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('ping')
    sub.add_parser('config')
    sub.add_parser('id')
    r = sub.add_parser('read'); r.add_argument('--words', type=int, default=0x400); r.add_argument('-o', '--output')
    c = sub.add_parser('compare'); c.add_argument('hexfile')
    sub.add_parser('erase')
    w = sub.add_parser('write'); w.add_argument('hexfile'); w.add_argument('--no-verify', action='store_true')
    w.add_argument('--ucfg', help='UCFG0..3 words, e.g. 0xD6,0xFB,0xF3,0xFF (default: from HEX, else IDE defaults)')
    e = sub.add_parser('eeread', help='read the data EEPROM (read-only)')
    e.add_argument('--start', type=lambda x: int(x, 0), default=0)
    e.add_argument('--count', type=lambda x: int(x, 0), default=256)
    sub.add_parser('probe', help='try entry timings and clock speeds; report which ones make the chip answer')
    rw = sub.add_parser('raw', help='send one engine script as is (no entry), e.g. "P1" or "P0;M100;P1;M20;A10,22,1CA3;M80;R0D"')
    rw.add_argument('script')
    rw.add_argument('--hold', type=float, default=0, help='keep the port open this many seconds (to measure pins)')
    a = ap.parse_args()

    p = open_programmer(a, half_us=a.half_us, verbose=a.verbose)
    if a.cmd == 'raw':
        print(p.run(a.script, raw=True))
        time.sleep(a.hold)
        return
    if a.cmd == 'probe':
        probe(p)
        return
    if a.cmd in ('erase', 'write') and not a.experimental:
        sys.exit('erase/write follow FMD\'s driver but are not yet confirmed on silicon; rerun with --experimental')
    p.enter()
    try:
        if a.cmd == 'ping':
            print('programmer:', p.run('?', raw=True))
            ws = p.read_words(8)
            show(0, ws)
            if all(x == 0x3FFF for x in ws):
                print('flash reads 0x3FFF: blank chip (normal for a new part) or not in programming mode; see "id"')
            elif all(x == 0 for x in ws):
                print('all 0x0000: no response. Check wiring and VDD switching')
        elif a.cmd == 'id':
            ws = p.read_area(0x2010, 16)
            show(0x2010, ws)
            print(f'word 0x2016 = {ws[6]:04X} (FMD checks its high byte: 0x01/0x10), word 0x201F (DEVID per datasheet) = {ws[15]:04X}')
            print('a blank or unresponsive chip reads 0x3FFF everywhere here; factory parts carry calibration/ID data')
        elif a.cmd == 'config':
            ws = p.read_config(8)
            show(0x2000, ws)
            print(f'UCFG0={ws[0] & 0xFF:02X} UCFG1={ws[1] & 0xFF:02X} UCFG2={ws[2] & 0xFF:02X} UCFG3={ws[3] & 0xFF:02X} '
                  f'(IDE checksum nibbles {"".join(f"{(x >> 8) & 0xF:X}" for x in ws[:4])}; '
                  f'"read" + fmdprog.ide_checksum recomputes it from the flash)')
        elif a.cmd == 'read':
            ws = p.read_words(a.words)
            if a.output:
                write_ihex({i: w for i, w in enumerate(ws)}, a.output)
                print(f'{a.output}: {len(ws)} words')
            else:
                show(0, ws)
        elif a.cmd == 'compare':
            from fmddis import fmd_to_pic14
            ref = flash_words(a.hexfile)
            ws = p.read_words(max(ref) + 1)
            fmd = sum(ws[k] == v for k, v in ref.items())
            pic = sum(ws[k] == fmd_to_pic14(v) for k, v in ref.items() if fmd_to_pic14(v) is not None)
            print(f'{len(ref)} words: {fmd} match the HEX as-is (FMD encoding), {pic} match its PIC14 equivalent')
        elif a.cmd == 'erase':
            p.erase(0x30)
            p.erase(0x31)
            print('erased flash (0x30) and UCFG area (0x31); calibration area untouched')
        elif a.cmd == 'write':
            write_hex(p, a.hexfile, a.ucfg, verify=not a.no_verify)
        elif a.cmd == 'eeread':
            data = p.read_eeprom(a.start, a.count)
            for i in range(0, len(data), 16):
                print(f'{a.start + i:02X}: ' + ' '.join(f'{x:02X}' for x in data[i:i + 16]))
    finally:
        p.leave()


if __name__ == '__main__':
    main()
