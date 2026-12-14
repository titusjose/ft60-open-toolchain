        include "rt.inc"
        global  __divuint
        extern  __fmd_udiv16
rt_divu16 code
__divuint:
        call    __fmd_udiv16
        movf    STK05, W
        movwf   STK00
        movf    STK04, W
        return
        end
