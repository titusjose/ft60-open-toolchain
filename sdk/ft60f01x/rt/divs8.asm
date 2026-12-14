        include "rt.inc"
        global  __divschar
        extern  __fmd_udiv8, __fmd_sabs8, __fmd_sres8
rt_divs8 code
__divschar:
        movwf   STK04
        xorwf   STK00, W
        movwf   STK05           ; quotient sign
        call    __fmd_sabs8
        call    __fmd_udiv8
        movf    STK01, W
        goto    __fmd_sres8
        end
