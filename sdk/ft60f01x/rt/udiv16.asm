; core: dividend W:STK00, divisor STK01:STK02
;   -> quotient STK04:STK05, remainder STK03:STK00. Uses STK06. Normalising division.
        include "rt.inc"
        global  __fmd_udiv16
rt_udiv16 code
__fmd_udiv16:
        movwf   STK03           ; remainder = dividend (STK03:STK00)
        clrf    STK04
        clrf    STK05
        movf    STK01, W
        iorwf   STK02, W
        btfsc   ZF
        return
        clrf    STK06
ud16_norm:
        incf    STK06, F
        btfsc   STK01, 7
        goto    ud16_loop
        bcf     CF
        rlf     STK02, F
        rlf     STK01, F
        goto    ud16_norm
ud16_loop:
        movf    STK01, W        ; compare r >= d, high byte first
        subwf   STK03, W
        btfss   ZF
        goto    ud16_cmp
        movf    STK02, W
        subwf   STK00, W
ud16_cmp:
        btfss   CF
        goto    ud16_shift      ; C = 0: quotient bit 0
        movf    STK02, W        ; r -= d
        subwf   STK00, F
        movf    STK01, W
        btfss   CF
        incfsz  STK01, W
        subwf   STK03, F
        bsf     CF
ud16_shift:
        rlf     STK05, F
        rlf     STK04, F
        bcf     CF
        rrf     STK01, F
        rrf     STK02, F
        decfsz  STK06, F
        goto    ud16_loop
        return
        end
