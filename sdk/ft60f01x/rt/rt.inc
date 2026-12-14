; Common definitions for the FT60F01X runtime (arithmetic helpers called by SDCC).
; SDCC pic14 convention: arguments MSB-first in W, STK00, STK01, ...; result MSB in W, rest in STK00...
; STK00..STK12 are in the shared bank (0x70-0x7F): no bank selection needed, and callers do not
; keep live values in them across calls, so helpers use them as scratch.
        radix   dec
        include "pft60f01x.inc"
        extern  STK00, STK01, STK02, STK03, STK04, STK05, STK06
        extern  STK07, STK08, STK09, STK10, STK11, STK12
#define CF STATUS, 0
#define ZF STATUS, 2
