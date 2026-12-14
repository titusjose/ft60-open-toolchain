; Code-space reads for generic pointers (FT60F01X). Pointer = STK00:STK01 (high:low word address of a
; RETLW table entry). PC is 10 bits: writing PCL jumps to PCLATH<1:0>:W, the RETLW returns to our caller.
;   __codeptrget1: W = byte at pointer (pointer unchanged)     [name used by SDCC-generated code]
;   __fmd_cget:    W = byte at pointer, then pointer++
        include "rt.inc"
        global  __codeptrget1, __fmd_cget
rt_gcode code
__codeptrget1:
        movf    STK00, W
        movwf   PCLATH
        movf    STK01, W
        movwf   PCL
__fmd_cget:
        movf    STK00, W
        movwf   PCLATH
        movf    STK01, W
        incf    STK01, F
        btfsc   ZF
        incf    STK00, F
        movwf   PCL
        end
