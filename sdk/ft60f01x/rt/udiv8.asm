; core: W = dividend, STK00 = divisor -> STK01 = quotient, STK02 = remainder. Uses STK03.
; Normalising division (vendor algorithm): iterations = 1 + leading zeros of the divisor.
        include "rt.inc"
        global  __fmd_udiv8
rt_udiv8 code
__fmd_udiv8:
        movwf   STK02           ; remainder = dividend
        clrf    STK01
        movf    STK00, F
        btfsc   ZF
        return                  ; /0: q = 0, r = a
        clrf    STK03
ud8_norm:
        incf    STK03, F
        btfsc   STK00, 7
        goto    ud8_loop
        bcf     CF
        rlf     STK00, F
        goto    ud8_norm
ud8_loop:
        movf    STK00, W
        subwf   STK02, W        ; C = (r >= d)
        btfsc   CF
        movwf   STK02
        rlf     STK01, F        ; q = q << 1 | C
        bcf     CF
        rrf     STK00, F
        decfsz  STK03, F
        goto    ud8_loop
        return
        end
