        include "rt.inc"
        global  __modsint
        extern  __fmd_udiv16, __fmd_sabs16, __fmd_sres16
rt_mods16 code
__modsint:
        movwf   STK08
        movwf   STK09           ; remainder sign = dividend sign
        call    __fmd_sabs16
        call    __fmd_udiv16
        movf    STK03, W
        goto    __fmd_sres16
        end
