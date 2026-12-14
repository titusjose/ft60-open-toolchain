        include "rt.inc"
        global  __moduint
        extern  __fmd_udiv16
rt_modu16 code
__moduint:
        call    __fmd_udiv16
        movf    STK03, W
        return
        end
