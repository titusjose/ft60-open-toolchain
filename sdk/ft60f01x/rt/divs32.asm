        include "rt.inc"
        global  __divslong
        extern  __fmd_udiv32, __fmd_q32out, __fmd_neg32a, __fmd_neg32b, __fmd_sign32
rt_divs32 code
__divslong:
        movwf   STK07
        xorwf   STK03, W
        bcf     STATUS, 5
        movwf   __fmd_sign32    ; quotient sign
        btfsc   STK03, 7
        call    __fmd_neg32b
        btfsc   STK07, 7
        call    __fmd_neg32a
        movf    STK07, W
        call    __fmd_udiv32
        call    __fmd_q32out
        bcf     STATUS, 5
        btfsc   __fmd_sign32, 7
        call    __fmd_neg32a
        movf    STK07, W
        return
        end
