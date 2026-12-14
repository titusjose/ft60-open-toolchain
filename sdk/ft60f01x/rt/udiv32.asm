; core: dividend W:STK00:STK01:STK02, divisor STK03..STK06
;   -> quotient STK08..STK11, remainder STK07:STK00:STK01:STK02. Uses STK12. Normalising division.
        include "rt.inc"
        global  __fmd_udiv32
rt_udiv32 code
__fmd_udiv32:
        movwf   STK07
        clrf    STK08
        clrf    STK09
        clrf    STK10
        clrf    STK11
        movf    STK03, W
        iorwf   STK04, W
        iorwf   STK05, W
        iorwf   STK06, W
        btfsc   ZF
        return
        clrf    STK12
ud32_norm:
        incf    STK12, F
        btfsc   STK03, 7
        goto    ud32_loop
        bcf     CF
        rlf     STK06, F
        rlf     STK05, F
        rlf     STK04, F
        rlf     STK03, F
        goto    ud32_norm
ud32_loop:
        movf    STK03, W        ; compare r >= d, MSB first (usually decided on the first byte)
        subwf   STK07, W
        btfss   ZF
        goto    ud32_cmp
        movf    STK04, W
        subwf   STK00, W
        btfss   ZF
        goto    ud32_cmp
        movf    STK05, W
        subwf   STK01, W
        btfss   ZF
        goto    ud32_cmp
        movf    STK06, W
        subwf   STK02, W
ud32_cmp:
        btfss   CF
        goto    ud32_shift
        movf    STK06, W        ; r -= d
        subwf   STK02, F
        movf    STK05, W
        btfss   CF
        incfsz  STK05, W
        subwf   STK01, F
        movf    STK04, W
        btfss   CF
        incfsz  STK04, W
        subwf   STK00, F
        movf    STK03, W
        btfss   CF
        incfsz  STK03, W
        subwf   STK07, F
        bsf     CF
ud32_shift:
        rlf     STK11, F
        rlf     STK10, F
        rlf     STK09, F
        rlf     STK08, F
        bcf     CF
        rrf     STK03, F
        rrf     STK04, F
        rrf     STK05, F
        rrf     STK06, F
        decfsz  STK12, F
        goto    ud32_loop
        return
        end
