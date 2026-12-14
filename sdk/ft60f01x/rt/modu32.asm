        include "rt.inc"
        global  __modulong
        extern  __fmd_udiv32
rt_modu32 code
__modulong:
        call    __fmd_udiv32
        movf    STK07, W
        return
        end
