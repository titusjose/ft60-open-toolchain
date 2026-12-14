        include "rt.inc"
        global  __divuchar
        extern  __fmd_udiv8
rt_divu8 code
__divuchar:
        call    __fmd_udiv8
        movf    STK01, W
        movwf   STK00
        retlw   0
        end
