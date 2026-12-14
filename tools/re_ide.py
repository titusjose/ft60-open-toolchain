# Needs: pip install capstone pefile. Path to FMDIDE.exe is hardcoded below.
"""Ad-hoc RE helper for FMDIDE.exe (PE32, MFC).
usage: re_ide.py strings <regex>          -> list matching strings (ascii+utf16) with VA and code xrefs
       re_ide.py dis <va_hex> <count>      -> disassemble with string annotations
       re_ide.py func <va_hex>             -> disassemble from the function start containing va to its ret(s)
"""
import re, struct, sys, bisect
import pefile, capstone

EXE = r'D:\FMDIDE3.1.1.8\FMDIDE.exe'
pe = pefile.PE(EXE, fast_load=True)
data = open(EXE, 'rb').read()
BASE = pe.OPTIONAL_HEADER.ImageBase
text = next(s for s in pe.sections if s.Name.startswith(b'.text'))
TVA, TRAW, TSIZE = BASE + text.VirtualAddress, text.PointerToRawData, text.SizeOfRawData
code = data[TRAW:TRAW + TSIZE]
md = capstone.Cs(capstone.CS_ARCH_X86, capstone.CS_MODE_32)
md.detail = False


def off2va(off):
    for s in pe.sections:
        if s.PointerToRawData <= off < s.PointerToRawData + s.SizeOfRawData:
            return BASE + s.VirtualAddress + off - s.PointerToRawData


def va2off(va):
    rva = va - BASE
    for s in pe.sections:
        if s.VirtualAddress <= rva < s.VirtualAddress + max(s.Misc_VirtualSize, s.SizeOfRawData):
            return s.PointerToRawData + rva - s.VirtualAddress


def str_at(va, maxlen=120):
    off = va2off(va)
    if off is None:
        return None
    b = data[off:off + maxlen * 2]
    m = re.match(rb'((?:[\x09\x0a\x0d\x20-\x7e]\x00){2,})', b)
    if m:
        return 'L"' + m.group(1).decode('utf-16le') + '"'
    m = re.match(rb'([\x09\x0a\x0d\x20-\x7e]{3,})\x00', b)
    if m:
        return '"' + m.group(1).decode() + '"'
    return None


def xrefs(va):
    pat = struct.pack('<I', va)
    return [TVA + m.start() for m in re.finditer(re.escape(pat), code)]


def disasm(va, count=60, stop_at_ret=False):
    off = va - TVA
    out = []
    for ins in md.disasm(code[off:off + count * 15], va):
        note = ''
        for h in re.findall(r'0x[0-9a-f]{6,8}', ins.op_str):
            s = str_at(int(h, 16))
            if s:
                note = '   ; ' + s[:100]
        out.append(f'{ins.address:08X}: {ins.mnemonic:6s} {ins.op_str}{note}')
        if len(out) >= count or (stop_at_ret and ins.mnemonic == 'ret'):
            break
    return out


def func_start(va):
    """Walk back to a likely prologue (push ebp; mov ebp, esp) preceded by padding/ret."""
    off = va - TVA
    for o in range(off, max(0, off - 0x8000), -1):
        if code[o:o + 3] == b'\x55\x8b\xec' and code[o - 1] in (0xcc, 0xc3, 0x90, 0xc2 if False else 0xcc):
            return TVA + o
    return va


if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'strings':
        rx = re.compile(sys.argv[2])
        for m in re.finditer(rb'(?:[\x20-\x7e]\x00){3,}', data):
            s = m.group().decode('utf-16le')
            if rx.search(s):
                va = off2va(m.start())
                print(f'{va:08X} W {s[:90]!r} xrefs={[hex(x) for x in xrefs(va)][:8]}')
        for m in re.finditer(rb'[\x20-\x7e]{4,}', data):
            s = m.group().decode()
            if rx.search(s):
                va = off2va(m.start())
                print(f'{va:08X} A {s[:90]!r} xrefs={[hex(x) for x in xrefs(va)][:8]}')
    elif cmd == 'dis':
        print('\n'.join(disasm(int(sys.argv[2], 16), int(sys.argv[3]))))
    elif cmd == 'func':
        va = int(sys.argv[2], 16)
        st = func_start(va)
        n = int(sys.argv[3]) if len(sys.argv) > 3 else 400
        print(f'; function start guess {st:08X}')
        print('\n'.join(disasm(st, n)))


def imports():
    pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_IMPORT']])
    m = {}
    for e in getattr(pe, 'DIRECTORY_ENTRY_IMPORT', []):
        for i in e.imports:
            m[i.address] = f'{e.dll.decode()}!{(i.name or b"#%d" % i.ordinal).decode()}'
    return m
