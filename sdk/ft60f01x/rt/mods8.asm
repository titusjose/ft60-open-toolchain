        include "rt.inc"
        global  __modschar
        extern  __fmd_udiv8, __fmd_sabs8, __fmd_sres8
rt_mods8 code
__modschar:
        movwf   STK04
        movwf   STK05           ; remainder takes the dividend's sign
        call    __fmd_sabs8
        call    __fmd_udiv8
        movf    STK02, W
        goto    __fmd_sres8
        end
