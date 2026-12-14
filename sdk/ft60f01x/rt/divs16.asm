        include "rt.inc"
        global  __divsint
        extern  __fmd_udiv16, __fmd_sabs16, __fmd_sres16
rt_divs16 code
__divsint:
        movwf   STK08
        xorwf   STK01, W
        movwf   STK09           ; quotient sign
        call    __fmd_sabs16
        call    __fmd_udiv16
        movf    STK05, W
        movwf   STK00
        movf    STK04, W
        goto    __fmd_sres16
        end
