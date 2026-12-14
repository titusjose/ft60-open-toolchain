"""Disassemble Intel HEX (ASCII or UTF-16) as PIC14 mid-range, printing FMD and Microchip mnemonics."""
import sys, re

def read_hex(path):
    raw = open(path, 'rb').read()
    txt = raw.decode('utf-16') if raw[:2] in (b'\xff\xfe', b'\xfe\xff') else raw.decode('ascii')
    mem, base = {}, 0
    for line in txt.split():
        line = line.strip().replace(' ', '')
        if not line.startswith(':'): continue
        b = bytes.fromhex(line[1:])
        n, addr, typ = b[0], (b[1] << 8) | b[2], b[3]
        if typ == 0:
            for i in range(n): mem[base + addr + i] = b[4 + i]
        elif typ == 4: base = ((b[4] << 8) | b[5]) << 16
    words = {}
    for a in sorted(mem):
        if a % 2 == 0: words[a // 2] = mem[a] | (mem.get(a + 1, 0) << 8)
    return words

# (mask, value, fmd, microchip, operand-kind)
OPS = [
    (0x3FFF, 0x0000, 'NOP', 'nop', ''), (0x3FFF, 0x0008, 'RET', 'return', ''),
    (0x3FFF, 0x0009, 'RETI', 'retfie', ''), (0x3FFF, 0x0063, 'SLEEP', 'sleep', ''),
    (0x3FFF, 0x0064, 'CLRWDT', 'clrwdt', ''), (0x3FFF, 0x0062, 'OPTION', 'option', ''),
    (0x3FF8, 0x0060, 'TRIS', 'tris', 'k3'),
    (0x3F80, 0x0080, 'STR', 'movwf', 'f'), (0x3F80, 0x0100, 'CLRW', 'clrw', ''),
    (0x3F80, 0x0180, 'CLRR', 'clrf', 'f'),
    (0x3F00, 0x0200, 'SUBWR', 'subwf', 'fd'), (0x3F00, 0x0300, 'DECR', 'decf', 'fd'),
    (0x3F00, 0x0400, 'IORWR', 'iorwf', 'fd'), (0x3F00, 0x0500, 'ANDWR', 'andwf', 'fd'),
    (0x3F00, 0x0600, 'XORWR', 'xorwf', 'fd'), (0x3F00, 0x0700, 'ADDWR', 'addwf', 'fd'),
    (0x3F00, 0x0800, 'LDR', 'movf', 'fd'), (0x3F00, 0x0900, 'COMR', 'comf', 'fd'),
    (0x3F00, 0x0A00, 'INCR', 'incf', 'fd'), (0x3F00, 0x0B00, 'DECRSZ', 'decfsz', 'fd'),
    (0x3F00, 0x0C00, 'RRR', 'rrf', 'fd'), (0x3F00, 0x0D00, 'RLR', 'rlf', 'fd'),
    (0x3F00, 0x0E00, 'SWAPR', 'swapf', 'fd'), (0x3F00, 0x0F00, 'INCRSZ', 'incfsz', 'fd'),
    (0x3C00, 0x1000, 'BCR', 'bcf', 'fb'), (0x3C00, 0x1400, 'BSR', 'bsf', 'fb'),
    (0x3C00, 0x1800, 'BTSC', 'btfsc', 'fb'), (0x3C00, 0x1C00, 'BTSS', 'btfss', 'fb'),
    (0x3800, 0x2000, 'LCALL', 'call', 'k11'), (0x3800, 0x2800, 'LJUMP', 'goto', 'k11'),
    (0x3C00, 0x3000, 'LDWI', 'movlw', 'k8'), (0x3C00, 0x3400, 'RETW', 'retlw', 'k8'),
    (0x3C00, 0x3800, 'IORWI', 'iorlw', 'k8'), (0x3F00, 0x3900, 'ANDWI', 'andlw', 'k8'),
    (0x3F00, 0x3A00, 'XORWI', 'xorlw', 'k8'), (0x3E00, 0x3C00, 'SUBWI', 'sublw', 'k8'),
    (0x3E00, 0x3E00, 'ADDWI', 'addlw', 'k8'),
]

def dis(w):
    for mask, val, fmd, mc, kind in OPS:
        if w & mask == val:
            f, d, b = w & 0x7F, (w >> 7) & 1, (w >> 7) & 7
            arg = {'': '', 'f': f'0x{f:02X}', 'fd': f'0x{f:02X}, {"F" if d else "W"}',
                   'fb': f'0x{f:02X}, {b}', 'k8': f'0x{w & 0xFF:02X}', 'k11': f'0x{w & 0x7FF:03X}',
                   'k3': f'{w & 7}'}[kind]
            return fmd, mc, arg
    return '???', '???', f'0x{w:04X}'

if __name__ == '__main__':
    for a, w in sorted(read_hex(sys.argv[1]).items()):
        fmd, mc, arg = dis(w)
        print(f'{a:04X}: {w:04X}  {fmd:7s} {arg:14s} ; {mc} {arg}')
