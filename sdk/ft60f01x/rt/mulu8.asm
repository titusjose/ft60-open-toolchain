; int _muluchar(unsigned char a [W], unsigned char b [STK00]) -> W:STK00      14 words
        include "rt.inc"
        global  __muluchar
rt_mulu8 code
__muluchar:
        movwf   STK01
        clrf    STK02           ; product high
        movlw   8
        movwf   STK03
        movf    STK01, W        ; W = a for the whole loop
        rrf     STK00, F        ; first multiplier bit -> C (bit shifted in leaves at the end)
mu8_loop:
        btfsc   CF
        addwf   STK02, F
        rrf     STK02, F
        rrf     STK00, F        ; product bit in, next multiplier bit out
        decfsz  STK03, F
        goto    mu8_loop
        movf    STK02, W
        return
        end
