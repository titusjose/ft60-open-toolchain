; long _mullong(long a [W:STK00:STK01:STK02], long b [STK03..STK06]) -> W:STK00:STK01:STK02
; LSB-first shift-add with early exit (same algorithm as vendor __lmul).
        include "rt.inc"
        global  __mullong
rt_mul32 code
__mullong:
        movwf   STK07           ; m = STK07..STK10
        movf    STK00, W
        movwf   STK08
        movf    STK01, W
        movwf   STK09
        movf    STK02, W
        movwf   STK10
        clrf    STK11           ; p = STK11:STK00:STK01:STK02
        clrf    STK00
        clrf    STK01
        clrf    STK02
ml_loop:
        bcf     CF
        rrf     STK03, F
        rrf     STK04, F
        rrf     STK05, F
        rrf     STK06, F        ; C = multiplier bit
        btfss   CF
        goto    ml_shift
        movf    STK10, W
        addwf   STK02, F
        movf    STK09, W
        btfsc   CF
        incfsz  STK09, W
        addwf   STK01, F
        movf    STK08, W
        btfsc   CF
        incfsz  STK08, W
        addwf   STK00, F
        movf    STK07, W
        btfsc   CF
        incfsz  STK07, W
        addwf   STK11, F
ml_shift:
        bcf     CF
        rlf     STK10, F
        rlf     STK09, F
        rlf     STK08, F
        rlf     STK07, F
        movf    STK03, W
        iorwf   STK04, W
        iorwf   STK05, W
        iorwf   STK06, W
        btfss   ZF
        goto    ml_loop
        movf    STK11, W
        return
        end
