        include "rt.inc"
        global  __modslong
        extern  __fmd_udiv32, __fmd_neg32a, __fmd_neg32b, __fmd_sign32
rt_mods32 code
__modslong:
        movwf   STK07
        bcf     STATUS, 5
        movwf   __fmd_sign32    ; remainder sign = dividend sign
        btfsc   STK03, 7
        call    __fmd_neg32b
        btfsc   STK07, 7
        call    __fmd_neg32a
        movf    STK07, W
        call    __fmd_udiv32    ; remainder already in STK07:STK00:STK01:STK02
        bcf     STATUS, 5
        btfsc   __fmd_sign32, 7
        call    __fmd_neg32a
        movf    STK07, W
        return
        end
