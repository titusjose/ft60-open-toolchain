"""Minimal instruction-set simulator for the FMD FT60F01X core (FMD encoding).
Cycle counts follow App Note ch.6: 1 cycle, 2 for LJUMP/LCALL/RET/RETI/RETW, taken skips and PCL writes.

Models: W, 2-bank RAM with PIC-style mirroring (core SFRs + 0x70-0x7F common),
INDF/FSR indirect access, PCL/PCLATH computed jumps, 8-level hardware stack,
C/DC/Z flags. Peripherals are not modelled; writes to LOG_ADDR are recorded
(test programs use it as an output channel) and SLEEP halts the simulation.

usage: python fmdsim.py file.hex [--trace] [--max N]
"""
import os, sys
sys.path.insert(0, os.path.dirname(__file__))
from fmdconv import read_ihex
from fmddis import fmd_to_pic14

EE_CYCLES = 200              # simulated EEPROM programming time (real: ~2 ms)
LOG_ADDR = 0x1C              # SOSCPRL: unused by tests, used as a printf-like channel
MIRRORED = {0x00, 0x02, 0x03, 0x04, 0x0A, 0x0B}
STATUS, PCL, FSR, PCLATH, INDF = 0x03, 0x02, 0x04, 0x0A, 0x00
C, DC, Z, RP0 = 0, 1, 2, 5


class Halt(Exception):
    pass


class FMDSim:
    def __init__(self, words, trace=False):
        self.rom = [0x3FFF] * 0x2000
        for a, w in words.items():
            if a < 0x2000:
                self.rom[a] = w
        self.ram = [0] * 0x100
        self.ram[STATUS] = 0x18
        self.w = 0
        self.pc = 0
        self.stack = []
        self.cycles = 0
        self.log = []
        self.trace = trace
        # data EEPROM model (datasheet 10): EEDAT 0x9A, EEADR 0x9B, EECON1 0x9C (RD b0, WREN1 b2,
        # WREN2 b4, WREN3 b5), EECON2 0x9D (WR b0). Programming takes EE_CYCLES instruction cycles.
        self.eeprom = [0xFF] * 256
        self.ee_busy = 0
        self.ee_writes = []          # (addr, value) completed/started writes
        self.ee_violations = []      # datasheet rule violations seen
        # Timer0 + interrupts (datasheet 8, 12): TMR0 counts instruction cycles through the OPTION
        # prescaler (PSA=OPTION.3 -> 1:1, else 1:2^(PS+1)); overflow sets INTCON.T0IF; with GIE and an
        # enabled source the CPU pushes PC, clears GIE and jumps to 0x004.
        self.ram[0x81] = 0xFF        # OPTION reset value
        self.presc = 0
        self.interrupts = 0

    # -------- memory
    def phys(self, f):
        if f == INDF:
            a = self.ram[FSR]
        else:
            a = ((self.ram[STATUS] >> RP0) & 1) << 7 | f
        lo = a & 0x7F
        if lo in MIRRORED or lo >= 0x40:        # core SFRs and all GPR (0x40-0x7F) are common
            a = lo
        return a

    def rd(self, f):
        a = self.phys(f)
        if a == INDF:           # INDF through FSR pointing at INDF reads 0
            return 0
        return self.ram[a]

    def wr(self, f, v):
        v &= 0xFF
        a = self.phys(f)
        if a == INDF:
            return
        if a == LOG_ADDR:
            self.log.append(v)
        self.ram[a] = v
        if a == 0x9D:                                    # EECON2: WR
            if v & 1 and not self.ee_busy:
                if self.ram[0x9C] & 0x34 == 0x34:
                    if self.ram[0x0B] & 0x80:
                        self.ee_violations.append(f'EEPROM write started with GIE=1 at 0x{self.pc:04X}')
                    adr = self.ram[0x9B]
                    self.eeprom[adr] = self.ram[0x9A]
                    self.ee_writes.append((adr, self.ram[0x9A]))
                    self.ee_busy = EE_CYCLES
                else:
                    self.ram[0x9D] &= ~1                 # WREN1..3 not all set: no write
        if a == 0x9C and v & 1:                          # EECON1.RD
            if self.ee_busy:
                self.ee_violations.append(f'EEPROM read during programming at 0x{self.pc:04X}')
            self.ram[0x9A] = self.eeprom[self.ram[0x9B]]
            self.ram[0x9C] &= ~1
        if a == PCL:
            self.pc = ((self.ram[PCLATH] & 3) << 8) | v    # PC is 10 bits (DS 2.1.26)
            self.cycles += 1

    def flag(self, bit, cond):
        if cond:
            self.ram[STATUS] |= 1 << bit
        else:
            self.ram[STATUS] &= ~(1 << bit)

    def getflag(self, bit):
        return (self.ram[STATUS] >> bit) & 1

    # -------- execution (decode via PIC14 equivalent)
    def step(self):
        if self.ee_busy:
            self.ee_busy -= 1
            if not self.ee_busy:                         # programming done
                self.ram[0x9D] &= ~1
                self.ram[0x9C] &= ~0x34
                self.ram[0x0C] |= 0x80                   # PIR1.EEIF
        word = self.rom[self.pc & 0x1FFF]
        p = fmd_to_pic14(word)
        if p is None:
            raise Halt(f'illegal opcode 0x{word:04X} at 0x{self.pc:04X}')
        if self.trace:
            from fmddis import dis
            m, arg, _ = dis(word)
            print(f'{self.pc:04X} {m:7s} {arg:14s} W={self.w:02X} S={self.ram[STATUS]:02X}')
        self.pc = (self.pc + 1) & 0x1FFF
        self.cycles += 1
        f, d, b, k = p & 0x7F, (p >> 7) & 1, (p >> 7) & 7, p & 0xFF
        top = p >> 12
        if top == 0:
            op = (p >> 8) & 0xF
            if op == 0:
                if p & 0x80: self.wr(f, self.w); return
                if p == 0x0008: self.pc = self.pop(); self.cycles += 1; return
                if p == 0x0009: self.pc = self.pop(); self.ram[0x0B] |= 0x80; self.cycles += 1; return
                if p == 0x0063: raise Halt('sleep')
                return                                   # nop / clrwdt
            if op == 1:
                if p & 0x80: self.wr(f, 0)
                else: self.w = 0
                self.flag(Z, 1); return
            x = self.rd(f)
            store = lambda r: self.wr(f, r) if d else setattr(self, 'w', r & 0xFF)
            if op == 0x2:   # subwf
                r = x - self.w
                self.flag(C, r >= 0); self.flag(DC, (x & 0xF) - (self.w & 0xF) >= 0)
                self.flag(Z, (r & 0xFF) == 0); store(r & 0xFF)
            elif op == 0x3: r = (x - 1) & 0xFF; self.flag(Z, r == 0); store(r)
            elif op == 0x4: r = x | self.w; self.flag(Z, r == 0); store(r)
            elif op == 0x5: r = x & self.w; self.flag(Z, r == 0); store(r)
            elif op == 0x6: r = x ^ self.w; self.flag(Z, r == 0); store(r)
            elif op == 0x7:
                r = x + self.w
                self.flag(C, r > 0xFF); self.flag(DC, (x & 0xF) + (self.w & 0xF) > 0xF)
                self.flag(Z, (r & 0xFF) == 0); store(r & 0xFF)
            elif op == 0x8: self.flag(Z, x == 0); store(x)
            elif op == 0x9: r = (~x) & 0xFF; self.flag(Z, r == 0); store(r)
            elif op == 0xA: r = (x + 1) & 0xFF; self.flag(Z, r == 0); store(r)
            elif op == 0xB:
                r = (x - 1) & 0xFF; store(r)
                if r == 0: self.skip()
            elif op == 0xC:
                r = (x >> 1) | (self.getflag(C) << 7); self.flag(C, x & 1); store(r)
            elif op == 0xD:
                r = ((x << 1) | self.getflag(C)) & 0xFF; self.flag(C, x & 0x80); store(r)
            elif op == 0xE: store(((x << 4) | (x >> 4)) & 0xFF)
            elif op == 0xF:
                r = (x + 1) & 0xFF; store(r)
                if r == 0: self.skip()
            return
        if top == 1:
            kind = (p >> 10) & 3
            x = self.rd(f)
            if kind == 0: self.wr(f, x & ~(1 << b))
            elif kind == 1: self.wr(f, x | (1 << b))
            elif kind == 2:
                if not (x >> b) & 1: self.skip()
            else:
                if (x >> b) & 1: self.skip()
            return
        if top == 2:
            tgt = ((self.ram[PCLATH] & 0x18) << 8) | (p & 0x7FF)
            if not p & 0x800:
                self.push(self.pc)
            self.pc = tgt
            self.cycles += 1                             # LCALL/LJUMP: 2 cycles
            return
        sub = (p >> 8) & 0x3F
        if sub & 0x3C == 0x30: self.w = k
        elif sub & 0x3C == 0x34: self.w = k; self.pc = self.pop(); self.cycles += 1
        elif sub == 0x38: self.w |= k; self.flag(Z, self.w == 0)
        elif sub == 0x39: self.w &= k; self.flag(Z, self.w == 0)
        elif sub == 0x3A: self.w ^= k; self.flag(Z, self.w == 0)
        elif sub & 0x3E == 0x3C:
            r = k - self.w
            self.flag(C, r >= 0); self.flag(DC, (k & 0xF) - (self.w & 0xF) >= 0)
            self.w = r & 0xFF; self.flag(Z, self.w == 0)
        else:
            r = k + self.w
            self.flag(C, r > 0xFF); self.flag(DC, (k & 0xF) + (self.w & 0xF) > 0xF)
            self.w = r & 0xFF; self.flag(Z, self.w == 0)

    def skip(self):
        self.pc = (self.pc + 1) & 0x1FFF
        self.cycles += 1

    def push(self, v):
        if len(self.stack) >= 8:
            raise Halt(f'hardware stack overflow (depth 8) at 0x{self.pc:04X}')
        self.stack.append(v)

    def pop(self):
        if not self.stack:
            raise Halt(f'stack underflow at 0x{self.pc:04X}')
        return self.stack.pop()

    def tick(self, n):
        opt = self.ram[0x81]
        if opt & 0x20:                                   # T0CS: external clock, not modelled
            return
        for _ in range(n):
            if opt & 0x08:
                inc = True
            else:
                self.presc += 1
                inc = self.presc >= (2 << (opt & 7))
                if inc:
                    self.presc = 0
            if inc:
                self.ram[0x01] = (self.ram[0x01] + 1) & 0xFF
                if self.ram[0x01] == 0:
                    self.ram[0x0B] |= 0x04               # T0IF

    def check_irq(self):
        ic = self.ram[0x0B]
        pending = (ic & 0x20 and ic & 0x04) or (ic & 0x10 and ic & 0x02) or (ic & 0x08 and ic & 0x01) or \
                  (ic & 0x40 and self.ram[0x0C] & self.ram[0x8C])
        if ic & 0x80 and pending:
            self.push(self.pc)
            self.ram[0x0B] &= ~0x80
            self.pc = 0x004
            self.cycles += 2
            self.interrupts += 1

    def run(self, max_cycles=2_000_000):
        try:
            while self.cycles < max_cycles:
                before = self.pc
                c0 = self.cycles
                self.step()
                self.tick(self.cycles - c0)
                if self.pc == before and not (self.ram[0x0B] & 0x80):   # "goto $" with interrupts off
                    return 'loop'
                self.check_irq()
            return 'timeout'
        except Halt as h:
            return str(h)


if __name__ == '__main__':
    sim = FMDSim(read_ihex(sys.argv[1]), trace='--trace' in sys.argv)
    mx = int(sys.argv[sys.argv.index('--max') + 1]) if '--max' in sys.argv else 2_000_000
    why = sim.run(mx)
    print(f'stopped: {why} after {sim.cycles} cycles; log={sim.log}')
