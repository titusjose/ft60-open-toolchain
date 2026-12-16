"""dapprog: use a stock CMSIS-DAP probe (DAPLink, WCH-LinkE in DAP mode, ...) as the FMD programmer.

No probe firmware is changed. The probe's pins are driven from the host with standard CMSIS-DAP commands
(DAP_SWJ_Pins, DAP_Delay, DAP_SWD_Sequence, packed with DAP_ExecuteCommands), and this module runs the
same script language as the fmdprog firmware (programmer/firmware/fmdprog/fmdprog_core.h). DapEngine has the
write()/readline() interface of a serial port, so tools/fmdprog.py and tests/hw/hwtest.py use it unchanged
(`--dap` instead of `--port`).

Waveform: the same as the firmware's (data changes only while CLK is low; reads sample DAT while CLK is
low, after FMD's turnaround edge). Pins change at USB command speed (about 1 us per step inside a packet);
between USB packets there are gaps of up to ~1 ms. The ICSP clock is static, so gaps are harmless; the power
glitch, the wait and the first key bit always go out in one packet.

Wirings (FT60F011A SOP-8: pin 1 VDD, pin 3 PA1/ICSPDAT, pin 5 PA0/ICSPCLK, pin 8 VSS):
  default  --dap-vdd swdio --dap-dat nreset   (works when the probe's nRESET is open-drain, as in DAPLink)
      SWCLK -> pin 5,  SWDIO -> pin 1 (the probe pin powers the chip; 100 nF pin 1-8),
      nRESET -> 220 R -> pin 3,  10 k from pin 3 to pin 1 (pull-up; nRESET only pulls low),  GND -> pin 8.
  alt      --dap-vdd nreset --dap-dat swdio   (needs a push-pull nRESET; reads use DAP_SWD_Sequence)
  uart     --dap-vdd uart                     (WCH-LinkE: its UART TX powers the chip, nRESET only senses VDD
                                               through 10 k, DAT on SWDIO through 220 R; see docs/PROGRAMMER.md)
      SWCLK -> pin 5,  SWDIO -> 220 R -> pin 3,  nRESET -> pin 1,  GND -> pin 8.
The probe's own 3V3/VCC pin stays unconnected in both: the chip is powered by the probe pin, as the ESP32 does.

Needs one of: pyusb + libusb (CMSIS-DAP v2, WinUSB: WCH-LinkE, most DAPLinks)   pip install pyusb libusb-package
              hidapi (CMSIS-DAP v1, HID)                                        pip install hidapi
"""
import sys, time

VERSION = 'fmdprog-dap 0.1'

ID_INFO, ID_CONNECT, ID_DISCONNECT, ID_DELAY = 0x00, 0x02, 0x03, 0x09
ID_SWJ_PINS, ID_SWJ_CLOCK, ID_SWJ_SEQUENCE, ID_SWD_SEQUENCE, ID_EXECUTE = 0x10, 0x11, 0x12, 0x1D, 0x7F
INFO_PRODUCT, INFO_SERIAL, INFO_FW_VERSION, INFO_CAPS = 0x02, 0x03, 0x04, 0xF0
INFO_PACKET_COUNT, INFO_PACKET_SIZE = 0xFE, 0xFF
PIN = {'swclk': 0x01, 'swdio': 0x02, 'tdi': 0x04, 'ntrst': 0x20, 'nreset': 0x80}


class DapError(RuntimeError):
    pass


# ----------------------------------------------------------------------------------------------- transports
class HidTransport:
    """CMSIS-DAP v1: 64-byte HID reports (hidapi)."""
    kind = 'hid'
    threaded = True                                 # read() may run in another thread than write()

    def __init__(self, info):
        import hid
        self.h = hid.device()
        self.h.open_path(info['path'])
        self.size = 64
        self.name = info.get('product_string') or 'CMSIS-DAP (HID)'

    def write(self, data):
        self.h.write(b'\x00' + bytes(data) + bytes(self.size - len(data)))

    def read(self):
        r = self.h.read(1024, 3000)
        if not r:
            raise DapError('probe did not answer (HID read timeout)')
        return bytes(r)

    def close(self):
        self.h.close()


class UsbTransport:
    """CMSIS-DAP v2: vendor interface with two bulk endpoints (WinUSB on Windows), via pyusb + libusb."""
    kind = 'usb'
    threaded = True

    def __init__(self, dev, intf, name):
        import usb.util
        self.dev, self.intf, self.name = dev, intf, name
        try:
            dev.set_configuration()
        except Exception:
            pass                                    # already configured (Windows/WinUSB)
        usb.util.claim_interface(dev, intf.bInterfaceNumber)
        eps = [e for e in intf.endpoints() if usb.util.endpoint_type(e.bmAttributes) == usb.util.ENDPOINT_TYPE_BULK]
        self.ep_out = next(e for e in eps if usb.util.endpoint_direction(e.bEndpointAddress) == usb.util.ENDPOINT_OUT)
        self.ep_in = next(e for e in eps if usb.util.endpoint_direction(e.bEndpointAddress) == usb.util.ENDPOINT_IN)
        self.size = self.ep_out.wMaxPacketSize

    def write(self, data):
        self.ep_out.write(bytes(data), 3000)

    def read(self):
        return bytes(self.ep_in.read(max(1024, self.ep_in.wMaxPacketSize), 3000))

    def close(self):
        import usb.util
        usb.util.release_interface(self.dev, self.intf.bInterfaceNumber)
        usb.util.dispose_resources(self.dev)


def _usb_backend():
    try:
        import libusb_package                       # bundles libusb-1.0.dll on Windows
        return libusb_package.get_libusb1_backend()
    except ImportError:
        return None


def list_probes():
    """[(description, opener)] for every CMSIS-DAP probe found; v2 (bulk) first."""
    found = []
    try:
        import usb.core, usb.util
        try:
            devs = list(usb.core.find(find_all=True, backend=_usb_backend()) or [])
        except usb.core.NoBackendError:
            devs = []
            print('dapprog: pyusb has no libusb backend: pip install libusb-package (needed for CMSIS-DAP v2 / WCH-LinkE)',
                  file=sys.stderr)
        for dev in devs:
            try:
                cfg = dev.get_active_configuration()
            except Exception:
                try:
                    cfg = dev[0]
                except Exception:
                    continue
            for intf in cfg:
                if intf.bInterfaceClass != 0xFF or intf.bNumEndpoints < 2:
                    continue
                try:
                    s = usb.util.get_string(dev, intf.iInterface) or '' if intf.iInterface else ''
                    prod = usb.util.get_string(dev, dev.iProduct) or ''
                except Exception:
                    continue
                if 'CMSIS-DAP' in s or 'CMSIS-DAP' in prod:
                    name = f'{prod} [{dev.idVendor:04X}:{dev.idProduct:04X}, CMSIS-DAP v2]'
                    found.append((name, lambda d=dev, i=intf, n=name: UsbTransport(d, i, n)))
    except ImportError:
        pass
    try:
        import hid
        for d in hid.enumerate():
            if 'CMSIS-DAP' in (d.get('product_string') or ''):
                name = f'{d["product_string"]} [{d["vendor_id"]:04X}:{d["product_id"]:04X}, CMSIS-DAP v1 HID]'
                found.append((name, lambda d=d: HidTransport(d)))
    except ImportError:
        pass
    return found


def open_probe(which='auto'):
    """which: 'auto' (first probe, v2 preferred), 'usb', 'hid', or a substring of the probe's name."""
    probes = list_probes()
    if which in ('usb', 'hid'):
        probes = [p for p in probes if p[0].endswith('v2]' if which == 'usb' else 'HID]')]
    elif which not in ('auto', '', None):
        probes = [p for p in probes if which.lower() in p[0].lower()]
    if not probes:
        hint = ('no CMSIS-DAP probe found. Install the USB libraries (pip install pyusb libusb-package hidapi); '
                'put a WCH-LinkE in DAP mode (hold ModeS while plugging in: blue LED on when idle); '
                'close Keil/MounRiver/WCH-LinkUtility/OpenOCD, which hold the probe open.')
        raise DapError(hint)
    return probes[0][1]()


# ------------------------------------------------------------------------------------------- CMSIS-DAP layer
class Dap:
    def __init__(self, transport):
        self.t = transport
        self.size = transport.size
        self.count = 1
        sz = self.info_int(INFO_PACKET_SIZE)
        if sz:
            self.size = min(sz, 1024) if transport.kind == 'usb' else sz
        self.count = max(1, min(self.info_int(INFO_PACKET_COUNT) or 1, 4))
        # DAP_ExecuteCommands (CMSIS-DAP >= 1.2) packs many commands per USB packet. Without it (e.g. WCH-LinkE
        # firmware) every command is its own packet: slower, and the half-bit delays are left out because each
        # USB round trip is already far longer than them.
        r = self.xfer([ID_EXECUTE, 1, ID_INFO, INFO_FW_VERSION])
        self.exec = r[0] == ID_EXECUTE
        # DAP_Delay must really wait: WCH-LinkE firmware answers it at once (handler 0x1646c in
        # FIRMWARE_CH32V305.bin only writes the status). Time a 20 ms delay; if it doesn't wait, the host waits.
        t0 = time.perf_counter()
        r = self.xfer([ID_DELAY, 0x20, 0x4E])   # 20000 us
        self.delay_ok = r[0] == ID_DELAY and time.perf_counter() - t0 > 0.015
        if getattr(transport, 'delay_works', None) is not None:   # simulated probes (no real time)
            self.delay_ok = transport.delay_works

    def xfer(self, req):
        self.t.write(bytes(req))
        return self.t.read()

    def info(self, ident):
        r = self.xfer([ID_INFO, ident])
        return r[2:2 + r[1]] if r[0] == ID_INFO else b''

    def info_int(self, ident):
        v = self.info(ident)
        return int.from_bytes(v, 'little') if v else 0

    def info_str(self, ident):
        return self.info(ident).split(b'\0')[0].decode(errors='replace')

    def run(self, cmds):
        """cmds: list of (request bytes, response length, sink or None, atomic group id or None).
        Packs them into DAP_ExecuteCommands packets (an atomic group never spans two packets), keeps up to
        `count` packets in flight, checks every response and calls sink(response) in order."""
        if not self.exec:
            return self._run_single(cmds)
        packets, cur, req_len, rsp_len, i = [], [], 2, 2, 0
        while i < len(cmds):
            grp = cmds[i][3]
            j = i + 1
            while grp is not None and j < len(cmds) and cmds[j][3] == grp:
                j += 1
            chunk = cmds[i:j]
            q = sum(len(c[0]) for c in chunk)
            s = sum(c[1] for c in chunk)
            if q + 2 > self.size or s + 2 > self.size:
                raise DapError(f'command group of {q} bytes does not fit a {self.size}-byte packet')
            if cur and (req_len + q > self.size or rsp_len + s > self.size or len(cur) + len(chunk) > 255):
                packets.append(cur); cur, req_len, rsp_len = [], 2, 2
            cur += chunk; req_len += q; rsp_len += s
            i = j
        if cur:
            packets.append(cur)
        inflight = []
        for k, pkt in enumerate(packets):
            self.t.write(bytes([ID_EXECUTE, len(pkt)]) + b''.join(c[0] for c in pkt))
            inflight.append(pkt)
            if len(inflight) >= self.count or k == len(packets) - 1:
                while inflight:
                    self._check(inflight.pop(0), self.t.read())

    def _run_single(self, cmds):
        """one command per packet (no atomic groups possible). On USB/HID transports a reader thread collects the
        replies while the commands are written back to back: ~120 us per command on a WCH-LinkE instead of ~175 us,
        which matters for the entry key (the chip only accepts it for a short time after power-up)."""
        if getattr(self.t, 'threaded', False) and len(cmds) > 1:
            import threading
            replies, err = [], []

            def reader():
                try:
                    for _ in cmds:
                        replies.append(self.t.read())
                except Exception as e:           # reported below
                    err.append(e)
            th = threading.Thread(target=reader, daemon=True)
            th.start()
            for c in cmds:
                self.t.write(c[0])
            th.join(10)
            if err or len(replies) != len(cmds):
                raise DapError(f'probe answered {len(replies)} of {len(cmds)} commands {err[0] if err else ""}')
            for c, r in zip(cmds, replies):
                self._check([c], bytes([ID_EXECUTE, 1]) + bytes(r))
            return
        inflight = []
        for k, c in enumerate(cmds):
            self.t.write(c[0])
            inflight.append(c)
            if len(inflight) >= self.count or k == len(cmds) - 1:
                while inflight:
                    r = self.t.read()
                    self._check([inflight.pop(0)], bytes([ID_EXECUTE, 1]) + bytes(r))

    def _check(self, pkt, r):
        if r[0] != ID_EXECUTE or r[1] != len(pkt):
            raise DapError(f'probe executed {r[1] if r[0] == ID_EXECUTE else "no"} of {len(pkt)} commands')
        pos = 2
        for req, n, sink, _ in pkt:
            sub = r[pos:pos + n]
            if len(sub) < n or sub[0] != req[0]:
                raise DapError(f'bad response to command {req[0]:#04x}: {sub.hex()}')
            if req[0] in (ID_DELAY, ID_SWD_SEQUENCE, ID_SWJ_SEQUENCE) and sub[1] != 0:
                raise DapError(f'command {req[0]:#04x} failed (status {sub[1]:#04x})')
            if sink:
                sink(sub)
            pos += n


# ---------------------------------------------------------------------------------------------- the engine
class DapEngine:
    """Runs fmdprog engine scripts on a CMSIS-DAP probe. Stream interface: write(b'script\\n'), readline()."""

    def __init__(self, transport, vdd='swdio', dat='nreset', log=None, uart=None):
        if vdd == 'uart':
            if dat != 'swdio':
                raise DapError('--dap-vdd uart needs --dap-dat swdio')
        elif vdd not in PIN or dat not in ('nreset', 'swdio') or vdd == dat or 'swclk' in (vdd, dat):
            raise DapError(f'unsupported wiring: VDD on {vdd}, DAT on {dat}')
        self.dap = Dap(transport)
        self.name = getattr(transport, 'name', 'CMSIS-DAP')
        self.m_clk, self.m_dat = PIN['swclk'], PIN[dat]
        self.m_vdd = 0 if vdd == 'uart' else PIN[vdd]
        # UART power (--dap-vdd uart): TX idles high and powers pin 1; a 0x00 byte at 1200 baud pulls it low for
        # ~7.5 ms, which is the power cycle. VDD can't be held off: "P0" only parks CLK/DAT low and marks the chip
        # off, and the next "P1" or entry does the pulse. nRESET (wired to pin 1, never written) senses VDD.
        self.uart = uart
        self.seq_write = dat == 'swdio' and (uart is not None or not self.dap.exec)
        self.vdd_on = True
        self.uart_gap_ms = 0.0                   # extra wait between "VDD seen on nRESET" and the entry key
        self.dat_od = dat == 'nreset'            # open-drain: 1 = released, the 10 k pull-up makes it high
        self.half = 5
        self.lsb = True
        self.entry = 'preset'                    # no-ExecuteCommands entry: 'preset' DAT before VDD on, or 'low'
        self.out = 0
        self.cmds, self.group, self.ngroups = [], None, 0
        self.replies = []
        self.log = log
        r = self.dap.xfer([ID_CONNECT, 1])       # SWD port: pins become outputs
        if r[0] != ID_CONNECT or r[1] != 1:
            raise DapError('DAP_Connect(SWD) failed')
        self._clock()
        if uart is not None:                    # nRESET only senses VDD: release it (an earlier session may have
            self._add([ID_SWJ_PINS, 0xC0, 0x80, 0, 0, 0, 0], 2)    # left it driven low); 0xC0, not 0x80: see _pins
        self._pins(clk=0, dat=0, vdd=0)
        self.flush()

    # --- stream interface (what fmdprog.Programmer expects of a serial port)
    def write(self, b):
        for line in b.decode().replace('\r', '\n').split('\n'):
            if line.strip():
                self.replies.append(self.script(line.strip()))

    def readline(self):
        return (self.replies.pop(0) + '\n').encode() if self.replies else b''

    def close(self):
        try:
            self._pins(clk=0, dat=0, vdd=0)
            self.flush()
            if self.uart is None:                # (WCH-LinkE: Disconnect would touch nRESET)
                self.dap.xfer([ID_DISCONNECT])
        finally:
            self.dap.t.close()
            if self.uart is not None:
                self.uart.close()

    # --- command builders
    def _add(self, req, rsp_len, sink=None):
        self.cmds.append((bytes(req), rsp_len, sink, self.group))

    def _clock(self):
        hz = max(1000, 500000 // max(1, self.half))
        r = self.dap.xfer([ID_SWJ_CLOCK, *hz.to_bytes(4, 'little')])
        if r[0] != ID_SWJ_CLOCK or r[1] != 0:
            raise DapError('DAP_SWJ_Clock failed')

    def _pins(self, **lv):
        if self.uart is not None:
            lv.pop('vdd', None)
            if not lv:
                return
        sel = 0
        for role, level in lv.items():
            m = {'clk': self.m_clk, 'dat': self.m_dat, 'vdd': self.m_vdd}[role]
            sel |= m
            self.out = (self.out | m) if level else (self.out & ~m)
        # Bit 6 is not a pin, and unselected value bits are ignored (CMSIS-DAP), so it changes nothing on the pins. It
        # keeps the value byte from ever being exactly 0x80: WCH-LinkE DAP firmware (handler at 0x171f2 in
        # FIRMWARE_CH32V305.bin) treats "nRESET=1, value 0x80" in SWD mode as a request for an ARM software reset and
        # runs an SWD transfer (AIRCR = 0x05FA0004) on SWCLK/SWDIO, which clocks the chip and leaves SWDIO undriven.
        self._add([ID_SWJ_PINS, (self.out & sel) | 0x40, sel, 0, 0, 0, 0], 2)

    def _delay(self, us):
        if not self.dap.delay_ok:               # the probe doesn't wait: send what's queued, then wait here
            self.flush()
            end = time.perf_counter() + us / 1e6
            while time.perf_counter() < end:
                pass
            return
        while us > 0:
            n = min(us, 0xFFFF)
            self._add([ID_DELAY, n & 0xFF, n >> 8], 2)
            us -= n

    def _sample(self, sink):
        """read the DAT line now (open-drain wiring: via the nRESET input of DAP_SWJ_Pins)"""
        self._add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, lambda r: sink.append(1 if r[1] & self.m_dat else 0))

    def begin_atomic(self):
        self.ngroups += 1
        self.group = self.ngroups

    def end_atomic(self):
        self.group = None

    def _half(self):
        if self.dap.exec:                        # without ExecuteCommands each command is a USB round trip already
            self._delay(self.half)

    def flush(self):
        cmds, self.cmds = self.cmds, []
        if cmds:
            self.dap.run(cmds)

    # --- protocol primitives (same waveform as fmdprog_core.h)
    def send_bits(self, v, n, atomic_first=False):
        if self.seq_write:
            # DAT on SWDIO without DAP_ExecuteCommands: DAP_SWJ_Sequence clocks up to 64 bits in one command (per
            # bit: SWDIO = bit, CLK low, CLK high; LSB first), so the entry key takes microseconds, not ~4 ms
            for k in range(0, n, 64):
                m = min(64, n - k)
                bits = (v >> k) & ((1 << m) - 1)
                self._add([ID_SWJ_SEQUENCE, m, *bits.to_bytes((m + 7) // 8, 'little')], 2)
            self._pins(clk=0)
            return
        if not self.dap.exec:
            # two commands per bit: "CLK low + next data" (probes set SWCLK before the other pins inside one
            # DAP_SWJ_Pins: CMSIS-DAP reference, DAPLink, WCH-LinkE handler 0x171f2), then "CLK high"
            for i in range(n):
                self._pins(clk=0, dat=(v >> i) & 1)
                self._pins(clk=1)
            self._pins(clk=0)
            return
        for i in range(n):
            self._pins(dat=(v >> i) & 1)               # change data while CLK is low
            self._half()
            self._pins(clk=1)
            if atomic_first and i == 0:
                self.end_atomic()
            self._half()
            self._pins(clk=0)

    def recv_byte(self):
        """FMD's read: one rising edge (turnaround), then 8 x (CLK low, sample, CLK high), then CLK low."""
        bits = []
        if self.dat_od:
            self._pins(dat=1)                           # release DAT
            self._pins(clk=1)
            self._half()
            for _ in range(8):
                self._pins(clk=0)
                self._half()
                self._sample(bits)
                self._pins(clk=1)
                self._half()
        else:
            # DAP_SWD_Sequence input, 9 cycles of (CLK low, wait, sample, CLK high, wait) starting with CLK low:
            # the first cycle's rising edge is the turnaround; its sample is dropped.
            self._pins(dat=0)
            self._add([ID_SWD_SEQUENCE, 1, 0x80 | 9], 2 + 2,
                      lambda r: bits.extend(((int.from_bytes(r[2:4], 'little') >> (k + 1)) & 1) for k in range(8)))
        self._pins(clk=0)
        self._pins(dat=0)
        return bits

    def op_read(self, op):
        self.send_bits(op & 0x1F, 5)
        bits = self.recv_byte()

        def value():
            if len(bits) != 8:
                raise DapError('read bits missing')
            return sum(b << i for i, b in enumerate(bits)) if self.lsb else sum(b << (7 - i) for i, b in enumerate(bits))
        return value

    def power(self, on):
        if self.uart is not None:
            if not on:
                self._pins(dat=0, clk=0)
                self.vdd_on = False
            elif not self.vdd_on:
                self.uart_cycle()
            return
        if not on:
            self._pins(dat=0, clk=0)
        self._pins(vdd=1 if on else 0)

    def sense(self):
        """VDD level seen on nRESET (UART power mode)"""
        r = []
        self._add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, lambda x: r.append((x[1] >> 7) & 1))
        self.flush()
        return r[0]

    def uart_cycle(self):
        """power-cycle the chip with a 0x00 byte on TX; returns when VDD is back (seen on nRESET)"""
        self._pins(dat=0, clk=0)                 # nothing may back-power the chip while it is off
        self.flush()
        self.uart.reset_input_buffer()
        self.uart.write(b'\0')
        t0 = time.perf_counter()
        while self.sense():
            if time.perf_counter() - t0 > 0.1:
                raise DapError('VDD (seen on nRESET) never went low: wire TX to pin 1 and RST to pin 1')
        t1 = time.perf_counter()
        while not self.sense():
            if time.perf_counter() - t1 > 0.1:
                raise DapError('VDD (seen on nRESET) did not come back after the TX pulse')
        self.vdd_on = True

    def entry_once(self, off, gap, key):
        # One command per USB packet: the first key bit is set up before the glitch (key bit 0 is 1 = DAT
        # released, so nothing back-powers the chip), and the off time and the key gap are each one USB round
        # trip (~0.1-1 ms; on silicon 10 us-20 ms off and 5 us-5 ms gap both entered programming mode).
        preset = self.entry == 'preset' and self.dat_od     # a released open-drain DAT can't back-power the chip
        self._pins(dat=key & 1 if preset else 0, clk=0)
        self._pins(vdd=0)
        if off > 1000:
            self._delay(off)
        self._pins(vdd=1)
        if gap > 1000:
            self._delay(gap)
        if self.seq_write:
            self.send_bits(key, 16)                           # one DAP_SWJ_Sequence
        else:
            if not preset:
                self._pins(dat=key & 1)
            self._pins(clk=1)
            self.send_bits(key >> 1, 15)
        self.flush()

    def entry_retry(self, off, gap, key, tries=8):
        """Without DAP_ExecuteCommands the 16-bit key takes ~4 ms (WCH-LinkE: ~120 us per command), and a chip
        whose program starts quickly after power-up is sometimes gone by then (2026-12-17: 6 of 10 entries with
        blink on the chip). So read ID word 0x2016 after each attempt (FMD's own check: high byte 0x01 or 0x10)
        and power-cycle and retry until it answers. A failed attempt changes nothing on the chip."""
        for _ in range(tries):
            self.entry_once(off, gap, key)
            r = self.script('X04;W0A,56;W0A,25;X04;I6;Q').split()
            if len(r) == 2 and (int(r[1], 16) >> 8) in (0x01, 0x10):
                return
        raise DapError(f'no answer to the entry key after {tries} power cycles')

    # --- the script interpreter (fmdprog_core.h fp_run)
    def script(self, s):
        reply = ['OK']
        i = 0

        def dec():
            nonlocal i
            j = i
            while i < len(s) and s[i].isdigit():
                i += 1
            return int(s[j:i] or '0')

        def hexv():
            nonlocal i
            j = i
            while i < len(s) and s[i] in '0123456789abcdefABCDEF':
                i += 1
            return int(s[j:i] or '0', 16)

        def comma():
            nonlocal i
            if i < len(s) and s[i] == ',':
                i += 1
        try:
            while i < len(s):
                c = s[i]; i += 1
                if c == 'P':
                    self.power(s[i] == '1'); i += 1
                elif c == 'U':
                    self._delay(dec())
                elif c == 'M':
                    ms = dec()
                    if ms <= 60:
                        self._delay(ms * 1000)          # on the probe: exact
                    else:
                        self.flush(); time.sleep(ms / 1000)
                elif c == 'K':
                    n = dec(); comma(); v = hexv()
                    self.send_bits(v, n)
                elif c == 'A':
                    off = dec(); comma(); gap = dec(); comma(); key = hexv()
                    self.flush()
                    if self.uart is not None:
                        self.uart_cycle()                # returns right after VDD is back: key gap ~0.2-0.5 ms
                        if self.uart_gap_ms:
                            time.sleep(self.uart_gap_ms / 1000)
                        self.send_bits(key, 16)          # one DAP_SWJ_Sequence (seq_write)
                    elif self.dap.exec:
                        self.begin_atomic()              # glitch, gap and first key bit in one packet
                        self._pins(dat=0, clk=0)
                        self._pins(vdd=0)
                        self._delay(off)
                        self._pins(vdd=1)
                        self._delay(gap)
                        self.send_bits(key, 16, atomic_first=True)
                    else:
                        self.entry_retry(off, gap, key)
                elif c == 'X':
                    self.send_bits(hexv() & 0x1F, 5)
                elif c == 'W':
                    op = hexv(); comma(); d = hexv()
                    self.send_bits((op & 0x1F) | (d << 5), 14)
                elif c == 'R':
                    f = self.op_read(hexv())
                    reply.append(lambda f=f: f'{f():02X}')
                elif c == 'Q':
                    hi = self.op_read(0x0D)
                    lo = self.op_read(0x0C)
                    self.send_bits(0x05, 5)
                    reply.append(lambda hi=hi, lo=lo: f'{((hi() & 0x7F) << 7) | (lo() & 0x7F):04X}')
                elif c == 'I':
                    for _ in range(dec()):
                        self.send_bits(0x05, 5)
                elif c == 'T':
                    self.half = dec()
                    self.flush(); self._clock()
                elif c == 'B':
                    self.lsb = s[i] == 'l'; i += 1
                elif c == '?':
                    reply.append(f'{VERSION} ({self.name})')
                elif c == 'E':
                    i += 1
                elif c in '; ':
                    pass
                else:
                    self.cmds = []
                    return f"ERR bad step '{c}'"
            self.flush()
        except DapError as e:
            self.cmds = []
            self.group = None
            return f'ERR {e}'
        return ' '.join(x if isinstance(x, str) else x() for x in reply)


def open_uart(t, port=None):
    """the probe's own USB serial port (same USB VID:PID as the probe) at 1200 baud, or the named port"""
    import re
    import serial
    import serial.tools.list_ports
    if not port:
        m = re.search(r'\[([0-9A-F]{4}):([0-9A-F]{4})', getattr(t, 'name', ''))
        ports = [p.device for p in serial.tools.list_ports.comports()
                 if m and p.vid == int(m.group(1), 16) and p.pid == int(m.group(2), 16)]
        if len(ports) != 1:
            raise DapError(f'cannot tell which serial port is the probe\'s UART ({ports or "none found"}): use --dap-uart COMx')
        port = ports[0]
    return serial.Serial(port, 1200)


def open_engine(which='auto', vdd='swdio', dat='nreset', uart=None):
    t = open_probe(which)
    return DapEngine(t, vdd=vdd, dat=dat, uart=open_uart(t, uart) if vdd == 'uart' else None)


def id_ok(ws):
    """FMD's own test: ID area word 0x2016 has high byte 0x01 or 0x10"""
    return (ws[6] >> 8) in (0x01, 0x10) and ws[6] != 0x3FFF


def diag(eng):
    """Probe diagnostics (no chip writes): USB round-trip time, pin read-back, entry variants."""
    if eng.uart is not None:
        print('(UART power mode: diag is the wiring check)')
        return check(eng)
    import time
    import fmdprog

    def raw():
        out = []
        eng._add([ID_SWJ_PINS, 0, 0, 0, 0, 0, 0], 2, lambda r: out.append(r[1]))
        eng.flush()
        return out[0]

    def fmt(b):
        return f'SWCLK={b & 1} SWDIO={(b >> 1) & 1} TDI={(b >> 2) & 1} nRESET={(b >> 7) & 1}  (raw {b:#04x})'

    n = 100
    t0 = time.perf_counter()
    for _ in range(n):
        raw()
    rt = (time.perf_counter() - t0) / n * 1000
    print(f'USB round trip: {rt:.2f} ms per command  (ExecuteCommands: {"yes" if eng.dap.exec else "no"}, '
          f'packets in flight {eng.dap.count})')
    print('pin read-back (what the probe reports as its pin inputs):')
    for label, lv in (('VDD off, CLK 0, DAT released', dict(vdd=0, clk=0, dat=1)),
                      ('VDD on,  CLK 0, DAT released', dict(vdd=1, clk=0, dat=1)),
                      ('VDD on,  CLK 0, DAT pulled low', dict(vdd=1, clk=0, dat=0)),
                      ('VDD on,  CLK 1, DAT released', dict(vdd=1, clk=1, dat=1)),
                      ('VDD on,  CLK 0, DAT released', dict(vdd=1, clk=0, dat=1))):
        if lv['vdd']:
            eng._pins(vdd=1); eng._pins(clk=lv['clk'], dat=lv['dat'])
        else:
            eng._pins(clk=0, dat=lv['dat']); eng._pins(vdd=0)
        eng._delay(5000)
        print(f'  {label:32s} -> {fmt(raw())}')
    eng._pins(dat=0, clk=0); eng._pins(vdd=0); eng.flush()
    m = {'clk': eng.m_clk, 'dat': eng.m_dat, 'vdd': eng.m_vdd}
    print(f'  (wiring roles: CLK={m["clk"]:#04x} DAT={m["dat"]:#04x} VDD={m["vdd"]:#04x}; DAT should follow the '
          f'pull-low, VDD should be 1 when on;\n   a program running on the chip can hold DAT low: PA1 is an output in most programs)')
    p = fmdprog.Programmer(stream=eng)
    for mode in ('preset', 'low'):
        eng.entry = mode
        time.sleep(0.3)
        t0 = time.perf_counter()
        p.enter()
        ws = p.read_area(0x2010, 16)
        p.leave()
        dt = time.perf_counter() - t0
        print(f'entry variant {mode:6s}: ' + ' '.join(f'{w:04X}' for w in ws) +
              f'  -> {"OK" if id_ok(ws) else "no valid answer"}  ({dt:.1f} s)')
    eng.entry = 'preset'


def check(eng):
    """Wiring check for the default wiring (VDD on SWDIO, DAT on nRESET + 10 k pull-up to pin 1), no chip writes.
    VDD off: a released open-drain nRESET is pulled to 0 V by the 10 k (pin 1 is unpowered); a push-pull nRESET
    reads 1. VDD on: the line must read 1 (pull-up works). Then it tries to read the chip's ID area."""
    def line():
        bits = []
        eng._sample(bits)
        eng.flush()
        return bits[0]
    ok = True
    if eng.uart is not None:
        import fmdprog
        print(f'VDD sense (nRESET wired to pin 1) now: {eng.sense()} (want 1: TX idles high and powers the chip)')
        t0 = time.perf_counter()
        eng.uart_cycle()
        print(f'TX power cycle: VDD went low and came back ({(time.perf_counter() - t0) * 1000:.1f} ms)')
        p = fmdprog.Programmer(stream=eng)
        p.enter()
        ws = p.read_area(0x2010, 16)
        p.leave()
        print('ID area 0x2010: ' + ' '.join(f'{w:04X}' for w in ws))
        ok = id_ok(ws)
        print(f'  chip answers; word 0x2016 = {ws[6]:04X}, DEVID word 0x201F = {ws[15]:04X}' if ok else
              f'  no valid answer from the chip (word 0x2016 = {ws[6]:04X})')
        print('wiring check PASSED' if ok else 'wiring check FAILED')
        return ok
    eng._pins(clk=0, dat=1); eng._pins(vdd=0); eng._delay(20000)
    off = line()
    eng._pins(vdd=1); eng._delay(20000)
    on = line()
    eng._pins(dat=0, clk=0); eng._pins(vdd=0); eng.flush()
    print(f'DAT line with VDD off: {off} (want 0)   with VDD on: {on} (want 1)')
    if eng.dat_od and off == 1:
        ok = False
        print('  DAT reads 1 with the chip unpowered: this probe\'s nRESET drives high (push-pull), or the 10 k pull-up goes\n'
              '  to the probe\'s 3V3 instead of chip pin 1. Push-pull nRESET: use the other wiring (--dap-vdd nreset --dap-dat swdio).')
    dat_low_on = eng.dat_od and on == 0
    import fmdprog
    p = fmdprog.Programmer(stream=eng)
    p.enter()
    ws = p.read_area(0x2010, 16)
    p.leave()
    print('ID area 0x2010: ' + ' '.join(f'{w:04X}' for w in ws))
    if id_ok(ws):
        print(f'  chip answers; word 0x2016 = {ws[6]:04X}, DEVID word 0x201F = {ws[15]:04X}')
        if dat_low_on:
            print('  (DAT read 0 with VDD on: the program on the chip drives PA1 low while it runs; that is fine)')
    else:
        ok = False
        if dat_low_on:
            print('  DAT reads 0 with the chip powered: no pull-up (10 k from pin 3 to pin 1), SWDIO does not power pin 1,\n'
                  '  or the program on the chip drives PA1 low.')
        print(f'  no valid answer from the chip (word 0x2016 = {ws[6]:04X}: its high byte should be 0x01 or 0x10).\n'
              '  Check CLK on pin 5, DAT on pin 3, VDD on pin 1, GND; then run: python tools/dapprog.py diag')
    print('wiring check PASSED' if ok else 'wiring check FAILED')
    return ok


def main():
    import argparse
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('cmd', choices=['list', 'info', 'check', 'diag'],
                    help='list probes; info: probe details; check: wiring check + ID read (no writes); '
                         'diag: timing, pin read-back and entry variants (no writes)')
    ap.add_argument('--probe', default='auto', help='auto, usb, hid or part of the probe name')
    ap.add_argument('--dap-vdd', default='swdio', choices=['swdio', 'nreset', 'tdi', 'uart'])
    ap.add_argument('--dap-dat', default=None, choices=['nreset', 'swdio'])
    ap.add_argument('--dap-uart', default=None, help='serial port of the probe\'s UART for --dap-vdd uart (default: found by USB ID)')
    a = ap.parse_args()
    try:
        if a.cmd == 'list':
            ps = list_probes()
            for n, _ in ps:
                print(n)
            if not ps:
                print('no CMSIS-DAP probe found (pip install pyusb libusb-package hidapi; WCH-LinkE: switch to DAP mode)')
            return
        t = open_probe(a.probe)
        if a.cmd == 'info':
            d = Dap(t)
            print('probe:', t.name)
            print('firmware:', d.info_str(INFO_FW_VERSION), ' product:', d.info_str(INFO_PRODUCT),
                  ' serial:', d.info_str(INFO_SERIAL))
            print(f'packet size {d.size}, packets in flight {d.count}, capabilities {d.info_int(INFO_CAPS):#04x}, '
                  f'DAP_ExecuteCommands {"yes" if d.exec else "no (one command per packet: slower)"}, '
                  f'DAP_Delay {"waits" if d.delay_ok else "does not wait (host waits instead)"}')
            t.close()
            return
        dat = a.dap_dat or ('swdio' if a.dap_vdd in ('uart', 'nreset') else 'nreset')
        eng = DapEngine(t, vdd=a.dap_vdd, dat=dat, uart=open_uart(t, a.dap_uart) if a.dap_vdd == 'uart' else None)
        try:
            ok = check(eng) if a.cmd == 'check' else (diag(eng) or True)
        finally:
            eng.close()
        sys.exit(0 if ok else 1)
    except DapError as e:
        sys.exit(f'CMSIS-DAP: {e}')


if __name__ == '__main__':
    sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
    main()
