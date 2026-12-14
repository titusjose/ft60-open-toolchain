; signed 32-bit helpers. All 13 STK bytes are busy in the core, so the sign lives in 1 byte of bank-0 RAM.
; __fmd_neg32a: negate STK07:STK00:STK01:STK02      __fmd_neg32b: negate STK03..STK06
        include "rt.inc"
        global  __fmd_neg32a, __fmd_neg32b, __fmd_sign32
rt_s32_d udata
__fmd_sign32 res 1
rt_s32  code
__fmd_neg32a:
        comf    STK02, F
        comf    STK01, F
        comf    STK00, F
        comf    STK07, F
        incf    STK02, F
        btfsc   ZF
        incf    STK01, F
        btfsc   ZF
        incf    STK00, F
        btfsc   ZF
        incf    STK07, F
        return
__fmd_neg32b:
        comf    STK06, F
        comf    STK05, F
        comf    STK04, F
        comf    STK03, F
        incf    STK06, F
        btfsc   ZF
        incf    STK05, F
        btfsc   ZF
        incf    STK04, F
        btfsc   ZF
        incf    STK03, F
        return
        end
