"""A fake CMSIS-DAP probe for tests: decodes the DAP commands tools/dapprog.py sends and drives the
pin-level FT60F01X model (target_sim "pins" mode) with what the probe pins would do.

Modelled like the CMSIS-DAP reference firmware (DAP.c, SW_DP.c):
  DAP_Connect(SWD): SWCLK and SWDIO driven high, nRESET released.  DAP_SWJ_Pins: sets the selected
  outputs, returns the pin inputs.  DAP_Delay: waits.  DAP_SWD_Sequence: per bit CLK low, wait, (sample or
  data), CLK high, wait; input sequences release SWDIO and drive it again at the end.
  nRESET is open-drain (1 = released) unless reset_od=False. Every packet starts after a 1 ms USB gap.
"""
ID_INFO, ID_CONNECT, ID_DISCONNECT, ID_DELAY = 0x00, 0x02, 0x03, 0x09
ID_SWJ_PINS, ID_SWJ_CLOCK, ID_SWD_SEQUENCE, ID_EXECUTE = 0x10, 0x11, 0x1D, 0x7F


class FakeDap:
    kind = 'usb'

    def __init__(self, sim, vdd='swdio', dat='nreset', size=64, count=1, reset_od=True, execute=True):
        self.sim = sim                         # object with pins(line) -> reply str, close() -> (rc, err)
        self.size, self.count = size, count
        self.name = f'fake CMSIS-DAP ({size}-byte packets)'
        self.role = {vdd: 'vdd', dat: 'dat', 'swclk': 'clk'}
        self.reset_od = reset_od
        self.delay_works = True                # DAP_Delay advances the model's time (not real time)
        self.execute = execute                 # False: answers DAP_ExecuteCommands with 0xFF (WCH-LinkE)
        self.latch = {'swclk': 0, 'swdio': 0, 'nreset': 1}
        self.connected = False
        self.half = 5
        self.out = []
        self.packets = 0

    # ---- pin-level effects
    def _apply(self, pin, ops):
        role = self.role.get(pin)
        if role is None or not self.connected and pin != 'nreset':
            return
        v = self.latch[pin]
        if role == 'clk':
            ops.append('C' if v else 'c')
        elif role == 'vdd':
            ops.append('V' if v else 'v')
        elif role == 'dat':
            if pin == 'nreset' and self.reset_od:
                ops.append('z' if v else 'd')
            else:
                ops.append('D' if v else 'd')

    def _cmd(self, req, ops, reads):
        c = req[0]
        if c == ID_INFO:
            ident = req[1]
            if ident == 0xFF:
                return bytes([c, 2]) + self.size.to_bytes(2, 'little'), 2
            if ident == 0xFE:
                return bytes([c, 1, self.count]), 2
            if ident == 0x04:
                return bytes([c, 6]) + b'2.1.0\0', 2
            return bytes([c, 0]), 2
        if c == ID_CONNECT:
            self.connected = True
            self.latch.update(swclk=1, swdio=1, nreset=1)
            for pin in sorted(('swdio', 'nreset', 'swclk'), key=lambda p: self.role.get(p) != 'vdd'):
                self._apply(pin, ops)        # all at once in the probe; VDD first here
            return bytes([c, req[1]]), 2
        if c == ID_DISCONNECT:
            self.connected = False
            ops.append('z')
            return bytes([c, 0]), 1
        if c == ID_SWJ_CLOCK:
            hz = int.from_bytes(req[1:5], 'little')
            self.half = max(1, 500000 // hz)
            return bytes([c, 0]), 5
        if c == ID_DELAY:
            ops.append(f'w{int.from_bytes(req[1:3], "little")},')
            return bytes([c, 0]), 3
        if c == ID_SWJ_PINS:
            out, sel = req[1], req[2]
            changed = []
            for pin, m in (('nreset', 0x80), ('swdio', 0x02), ('swclk', 0x01)):
                if sel & m:
                    self.latch[pin] = 1 if out & m else 0
                    changed.append(pin)
            # the pins change together: apply VDD-on first and VDD-off last, so no false back-powering
            changed.sort(key=lambda p: (self.role.get(p) == 'vdd') * (-1 if self.latch[p] else 1))
            for pin in changed:
                self._apply(pin, ops)
            resp = bytearray([c, (self.latch['swclk'] * 0x01) | (self.latch['swdio'] * 0x02) | (self.latch['nreset'] * 0x80)])
            if sel == 0:                       # a pure read: sample the DAT line
                dat_pin = next(p for p, r in self.role.items() if r == 'dat')
                ops.append('r')
                reads.append((resp, 1, {'swdio': 0x02, 'nreset': 0x80}[dat_pin]))
            return resp, 7
        if c == 0x12:                          # DAP_SWJ_Sequence: per bit SWDIO = bit, CLK low, CLK high (LSB first)
            n = req[1] or 256
            for k in range(n):
                self.latch['swdio'] = (req[2 + k // 8] >> (k % 8)) & 1
                self._apply('swdio', ops)
                self.latch['swclk'] = 0
                self._apply('swclk', ops)
                ops.append(f'w{self.half},')
                self.latch['swclk'] = 1
                self._apply('swclk', ops)
                ops.append(f'w{self.half},')
            return bytes([c, 0]), 2 + (n + 7) // 8
        if c == ID_SWD_SEQUENCE:
            nseq, pos = req[1], 2
            resp = bytearray([c, 0])
            for _ in range(nseq):
                info = req[pos]; pos += 1
                n = info & 0x3F or 64
                if info & 0x80:
                    ops.append('z' if self.role.get('swdio') == 'dat' else '')
                    start = len(resp)
                    resp += bytes((n + 7) // 8)
                    for k in range(n):
                        ops += ['c', f'w{self.half},', 'r', 'C', f'w{self.half},']
                        reads.append((resp, start + k // 8, 1 << (k % 8)))
                    self.latch['swclk'] = 1
                    if self.role.get('swdio') == 'dat':
                        self._apply('swdio', ops)     # output enabled again with the old latch value
                else:
                    raise NotImplementedError('output SWD sequences are not used')
            return resp, pos
        raise NotImplementedError(f'DAP command {c:#04x}')

    # ---- transport interface
    def write(self, pkt):
        ops, reads = [f'w1000,'], []
        if pkt[0] == ID_EXECUTE and not self.execute:
            self.packets += 1
            self.out.append(bytes([0xFF]))
            return
        if pkt[0] == ID_EXECUTE:
            n, pos, parts = pkt[1], 2, [bytes([ID_EXECUTE, pkt[1]])]
            for _ in range(n):
                r, used = self._cmd(pkt[pos:], ops, reads)
                parts.append(r)
                pos += used
        else:
            parts = [self._cmd(pkt, ops, reads)[0]]
        bits = self.sim.pins(''.join(ops))
        bits = '' if bits == '.' else bits
        if len(bits) != len(reads):
            raise RuntimeError(f'sim returned {len(bits)} samples, expected {len(reads)}')
        for (buf, idx, mask), b in zip(reads, bits):
            if b == '1':
                buf[idx] |= mask
            else:
                buf[idx] &= ~mask & 0xFF
        self.packets += 1
        self.out.append(b''.join(bytes(x) for x in parts))   # after the samples are filled in

    def read(self):
        return self.out.pop(0)

    def close(self):
        pass
