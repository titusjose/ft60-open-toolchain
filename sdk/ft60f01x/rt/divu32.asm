        include "rt.inc"
        global  __divulong, __fmd_q32out
        extern  __fmd_udiv32
rt_divu32 code
__divulong:
        call    __fmd_udiv32
; quotient STK08..STK11 -> STK07:STK00:STK01:STK02, W = high byte
__fmd_q32out:
        movf    STK11, W
        movwf   STK02
        movf    STK10, W
        movwf   STK01
        movf    STK09, W
        movwf   STK00
        movf    STK08, W
        movwf   STK07
        return
        end
