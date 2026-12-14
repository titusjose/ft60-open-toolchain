; signed 8-bit helpers.
; __fmd_sabs8: in STK04 = a, STK00 = b -> W = |a|, STK00 = |b|
; __fmd_sres8: in W = magnitude (0..128), STK05.7 = negative -> W:STK00 = signed int result
        include "rt.inc"
        global  __fmd_sabs8, __fmd_sres8
rt_s8   code
__fmd_sabs8:
        btfss   STK00, 7
        goto    sa8_a
        comf    STK00, F
        incf    STK00, F
sa8_a:
        movf    STK04, W
        btfsc   STK04, 7
        sublw   0
        return
__fmd_sres8:
        btfsc   STK05, 7
        sublw   0
        movwf   STK00
        btfss   STK05, 7
        retlw   0
        movlw   0xFF
        btfsc   ZF
        movlw   0
        return
        end
