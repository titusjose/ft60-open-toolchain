; int _mulint(int a [W:STK00], int b [STK01:STK02]) -> W:STK00
; LSB-first shift-add with early exit when the remaining multiplier is 0 (same as vendor __wmul).
        include "rt.inc"
        global  __mulint
rt_mul16 code
__mulint:
        movwf   STK03           ; m = STK03:STK04
        movf    STK00, W
        movwf   STK04
        clrf    STK05           ; p = STK05:STK00
        clrf    STK00
mi_loop:
        bcf     CF
        rrf     STK01, F
        rrf     STK02, F        ; C = multiplier bit
        btfss   CF
        goto    mi_shift
        movf    STK04, W
        addwf   STK00, F
        btfsc   CF
        incf    STK05, F
        movf    STK03, W
        addwf   STK05, F
mi_shift:
        bcf     CF
        rlf     STK04, F
        rlf     STK03, F
        movf    STK01, W
        iorwf   STK02, W
        btfss   ZF
        goto    mi_loop
        movf    STK05, W
        return
        end
