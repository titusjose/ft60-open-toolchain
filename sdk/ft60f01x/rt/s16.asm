; signed 16-bit helpers.
; __fmd_sabs16: a = STK08:STK00, b = STK01:STK02 -> both made non-negative; W = |a| high
; __fmd_sres16: W:STK00 = magnitude, STK09.7 = negative -> W:STK00 = signed result
        include "rt.inc"
        global  __fmd_sabs16, __fmd_sres16
rt_s16  code
__fmd_sabs16:
        btfss   STK01, 7
        goto    sa16_a
        comf    STK02, F
        comf    STK01, F
        incf    STK02, F
        btfsc   ZF
        incf    STK01, F
sa16_a:
        btfss   STK08, 7
        goto    sa16_done
        comf    STK00, F
        comf    STK08, F
        incf    STK00, F
        btfsc   ZF
        incf    STK08, F
sa16_done:
        movf    STK08, W
        return
__fmd_sres16:
        btfss   STK09, 7
        return
        movwf   STK08
        comf    STK00, F
        comf    STK08, F
        incf    STK00, F
        btfsc   ZF
        incf    STK08, F
        movf    STK08, W
        return
        end
