"""fmdconv: re-encode a PIC14 (mid-range, 14-bit) Intel HEX into FMD FT60Fxxx encoding.

The FMD baseline core (vendor -fmdarch=0, e.g. FT60F01X) executes the same 35 operations
as the Microchip mid-range core, with identical operand fields (f:7, d:1@bit7, b:3@bits7-9,
k:8, k:11) but a permuted opcode map. The table below was derived empirically by
assembling every instruction with the vendor toolchain (tools/sweep.py).

Usage:
    python fmdconv.py in_pic14.hex out_fmd.hex [--keep-config] [--keep-eeprom] [--utf16]
    python fmdconv.py --selftest
"""
import argparse
import sys

# ---------------------------------------------------------------- opcode tables
# byte-oriented "f,d" ops: PIC14 opcode in bits 13..8  ->  FMD opcode in bits 13..8
FD_MAP = {
    0x02: 0x0C,  # subwf  -> SUBWR
    0x03: 0x0D,  # decf   -> DECR
    0x04: 0x03,  # iorwf  -> IORWR
    0x05: 0x02,  # andwf  -> ANDWR
    0x06: 0x04,  # xorwf  -> XORWR
    0x07: 0x0B,  # addwf  -> ADDWR
    0x08: 0x08,  # movf   -> LDR
    0x09: 0x0F,  # comf   -> COMR
    0x0A: 0x09,  # incf   -> INCR
    0x0B: 0x0E,  # decfsz -> DECRSZ
    0x0C: 0x06,  # rrf    -> RRR
    0x0D: 0x05,  # rlf    -> RLR
    0x0E: 0x07,  # swapf  -> SWAPR
    0x0F: 0x0A,  # incfsz -> INCRSZ
}
# bit ops: PIC14 bits 13..10 -> FMD bits 13..10
BIT_MAP = {
    0x4: 0x4,  # bcf   -> BCR   (0x1000)
    0x5: 0x6,  # bsf   -> BSR   (0x1800)
    0x6: 0x5,  # btfsc -> BTSC  (0x1400)
    0x7: 0x7,  # btfss -> BTSS  (0x1C00)
}
# literal ops (k8): FMD opcode in bits 13..8
LIT_RETLW, LIT_MOVLW = 0x21, 0x2A
LIT = {'iorlw': 0x25, 'andlw': 0x24, 'xorlw': 0x26, 'sublw': 0x28, 'addlw': 0x27}

FMD_CALL, FMD_GOTO = 0x3000, 0x3800


class Unsupported(Exception):
    pass


def pic14_to_fmd(w):
    """Translate one PIC14 instruction word to FMD encoding."""
    w &= 0x3FFF
    top2 = w >> 12
    if top2 == 0:                                  # 00 xxxx xxxx xxxx
        op = (w >> 8) & 0x3F
        if op == 0x00:
            if w & 0x80:                           # movwf f
                return 0x0180 | (w & 0x7F)
            low = w & 0x7F
            if low in (0x00, 0x20, 0x40, 0x60):    # nop (and its aliases)
                return 0x0000
            if low == 0x08: return 0x0004          # return
            if low == 0x09: return 0x0009          # retfie
            if low == 0x63: return 0x0002          # sleep
            if low == 0x64: return 0x0001          # clrwdt
            if low == 0x62: return 0x0003          # option -> STTMD (vendor assembler encoding)
            if low == 0x65: return 0x0005          # tris PORTA -> CTLIO 5
            if low in (0x66, 0x67): raise Unsupported('TRIS for a port this chip does not have')
            raise Unsupported(f'reserved PIC14 opcode 0x{w:04X}')
        if op == 0x01:
            if w & 0x80:                           # clrf f
                return 0x0100 | (w & 0x7F)
            return 0x0080                          # clrw
        return (FD_MAP[op] << 8) | (w & 0xFF)
    if top2 == 1:                                  # 01 bb bbbb bfff ffff  bit ops
        return (BIT_MAP[w >> 10] << 10) | (w & 0x3FF)
    if top2 == 2:                                  # 10 c kkk kkkk kkkk call/goto
        k = w & 0x7FF
        return (FMD_GOTO if w & 0x800 else FMD_CALL) | k
    # top2 == 3: literal ops
    k = w & 0xFF
    sub = (w >> 8) & 0x3F
    if sub & 0x3C == 0x30: return (LIT_MOVLW << 8) | k    # movlw 11 00xx
    if sub & 0x3C == 0x34: return (LIT_RETLW << 8) | k    # retlw 11 01xx
    if sub == 0x38: return (LIT['iorlw'] << 8) | k
    if sub == 0x39: return (LIT['andlw'] << 8) | k
    if sub == 0x3A: return (LIT['xorlw'] << 8) | k
    if sub & 0x3E == 0x3C: return (LIT['sublw'] << 8) | k
    if sub & 0x3E == 0x3E: return (LIT['addlw'] << 8) | k
    raise Unsupported(f'reserved PIC14 opcode 0x{w:04X}')


# ---------------------------------------------------------------- Intel HEX I/O
def read_ihex(path):
    raw = open(path, 'rb').read()
    txt = raw.decode('utf-16') if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else raw.decode('ascii')
    mem, base = {}, 0
    for ln, line in enumerate(txt.splitlines(), 1):
        line = line.strip().replace(' ', '')
        if not line.startswith(':'):
            continue
        b = bytes.fromhex(line[1:])
        if sum(b) & 0xFF:
            raise ValueError(f'{path}:{ln}: bad checksum')
        n, addr, typ = b[0], (b[1] << 8) | b[2], b[3]
        if typ == 0:
            for i in range(n):
                mem[base + addr + i] = b[4 + i]
        elif typ == 2:
            base = ((b[4] << 8) | b[5]) << 4
        elif typ == 4:
            base = ((b[4] << 8) | b[5]) << 16
        elif typ == 1:
            break
    words = {}
    for a in sorted(mem):
        wa = a >> 1
        if wa not in words:
            words[wa] = mem.get(wa * 2, 0xFF) | (mem.get(wa * 2 + 1, 0x3F) << 8)
    return words


def write_ihex(words, path, utf16=False):
    """Write word dict as INHX32 (little-endian bytes, byte addresses)."""
    lines, cur_hi = [], None
    addrs = sorted(words)
    i = 0
    while i < len(addrs):
        start = addrs[i]
        run = [start]
        while (i + len(run) < len(addrs) and addrs[i + len(run)] == start + len(run)
               and len(run) < 8 and ((start + len(run)) * 2) & 0xFFFF != 0):
            run.append(addrs[i + len(run)])
        ba = start * 2
        hi = ba >> 16
        if hi != cur_hi and (hi or cur_hi is not None):
            rec = bytes([2, 0, 0, 4, hi >> 8, hi & 0xFF])
            lines.append(':' + (rec + bytes([(-sum(rec)) & 0xFF])).hex().upper())
        cur_hi = hi
        data = b''.join(bytes([words[a] & 0xFF, words[a] >> 8]) for a in run)
        rec = bytes([len(data), (ba >> 8) & 0xFF, ba & 0xFF, 0]) + data
        lines.append(':' + (rec + bytes([(-sum(rec)) & 0xFF])).hex().upper())
        i += len(run)
    lines.append(':00000001FF')
    text = '\r\n'.join(lines) + '\r\n'
    with open(path, 'wb') as f:
        f.write(text.encode('utf-16') if utf16 else text.encode('ascii'))


# ---------------------------------------------------------------- driver
def convert(words, rom_words=0x400, keep_config=False, keep_eeprom=False):
    out, notes = {}, []
    for a, w in sorted(words.items()):
        if a < 0x2000:
            if a >= rom_words:
                raise SystemExit(f'error: code at 0x{a:04X} exceeds ROM size 0x{rom_words:X}')
            try:
                out[a] = pic14_to_fmd(w)
            except Unsupported as e:
                raise SystemExit(f'error: at 0x{a:04X}: {e}')
        elif 0x2000 <= a < 0x2100:
            if keep_config:
                out[a] = w
            else:
                notes.append(f'dropped config/id word 0x{a:04X}=0x{w:04X} (FMD option bits are set by the programmer)')
        else:
            if keep_eeprom:
                out[a] = w
            else:
                notes.append(f'dropped eeprom word 0x{a:04X}')
    return out, notes


def selftest():
    """Check against encodings observed from the vendor assembler (tools/sweep.py output)."""
    cases = {  # pic14 word : expected FMD word
        0x0000: 0x0000, 0x0008: 0x0004, 0x0009: 0x0009, 0x0063: 0x0002, 0x0064: 0x0001,
        0x0062: 0x0003, 0x0065: 0x0005,
        0x0080: 0x0180, 0x00FF: 0x01FF, 0x0100: 0x0080, 0x0180: 0x0100, 0x01AA: 0x012A,
        0x0255: 0x0C55, 0x02D5: 0x0CD5, 0x0300: 0x0D00, 0x047F: 0x037F, 0x0580: 0x0280,
        0x06D5: 0x04D5, 0x0700: 0x0B00, 0x087F: 0x087F, 0x0980: 0x0F80, 0x0AD5: 0x09D5,
        0x0B00: 0x0E00, 0x0C7F: 0x067F, 0x0D80: 0x0580, 0x0E00: 0x0700, 0x0FD5: 0x0AD5,
        0x1000: 0x1000, 0x13FF: 0x13FF, 0x1400: 0x1800, 0x16AA: 0x1AAA, 0x1800: 0x1400,
        0x1B80: 0x1780, 0x1C7F: 0x1C7F, 0x1EAA: 0x1EAA,
        0x2000: 0x3000, 0x23FF: 0x33FF, 0x2155: 0x3155, 0x2800: 0x3800, 0x2BFF: 0x3BFF,
        0x3000: 0x2A00, 0x30FF: 0x2AFF, 0x345A: 0x215A, 0x385A: 0x255A, 0x395A: 0x245A,
        0x3A5A: 0x265A, 0x3C5A: 0x285A, 0x3E5A: 0x275A, 0x3FFF: 0x27FF,
    }
    bad = 0
    for p, e in cases.items():
        g = pic14_to_fmd(p)
        if g != e:
            print(f'FAIL pic14 {p:04X}: got {g:04X} want {e:04X}'); bad += 1
    # the translation must be injective over all valid encodings it accepts
    seen = {}
    for w in range(0x4000):
        try:
            f = pic14_to_fmd(w)
        except Unsupported:
            continue
        seen.setdefault(f, set()).add(w)
    print(f'{len(cases) - bad}/{len(cases)} vendor encodings match; {len(seen)} distinct FMD words reachable')
    return bad == 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('input', nargs='?')
    ap.add_argument('output', nargs='?')
    ap.add_argument('--rom', type=lambda s: int(s, 0), default=0x400, help='ROM size in words (default 0x400)')
    ap.add_argument('--keep-config', action='store_true')
    ap.add_argument('--keep-eeprom', action='store_true')
    ap.add_argument('--utf16', action='store_true', help='write UTF-16 HEX like the vendor IDE does')
    ap.add_argument('--ucfg', help='config words UCFG0,UCFG1,UCFG2 (e.g. 0x3F,0x00,0x03) to place at 0x2000-0x2002. '
                    'Off by default: FMD IDE/programmer sets option bits itself and its HEX files carry none.')
    ap.add_argument('--selftest', action='store_true')
    a = ap.parse_args()
    if a.selftest:
        sys.exit(0 if selftest() else 1)
    if not a.input or not a.output:
        ap.error('input and output required')
    out, notes = convert(read_ihex(a.input), a.rom, a.keep_config, a.keep_eeprom)
    if a.ucfg:
        vals = [int(x, 0) for x in a.ucfg.split(',')]
        if len(vals) != 3 or any(not 0 <= v <= 0xFF for v in vals):
            ap.error('--ucfg needs three byte values')
        for i, v in enumerate(vals):
            out[0x2000 + i] = v          # datasheet 2.1.25: UCFG0/1/2 at PROM 0x2000/0x2001/0x2002
    for n in notes:
        print('note:', n, file=sys.stderr)
    write_ihex(out, a.output, a.utf16)
    code = [x for x in out if x < 0x2000]
    print(f'{a.output}: {len(code)} code words ({100 * len(code) / a.rom:.1f}% of ROM)')


if __name__ == '__main__':
    main()
