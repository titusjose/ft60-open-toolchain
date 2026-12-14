        include "rt.inc"
        global  __moduchar
        extern  __fmd_udiv8
rt_modu8 code
__moduchar:
        call    __fmd_udiv8
        movf    STK02, W
        movwf   STK00
        retlw   0
        end
