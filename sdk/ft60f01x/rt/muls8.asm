; int _mulschar(signed char a [W], signed char b [STK00]) -> W:STK00
; unsigned product, then hi -= (a<0 ? b : 0) + (b<0 ? a : 0)
        include "rt.inc"
        global  __mulschar
        extern  __muluchar
rt_muls8 code
__mulschar:
        movwf   STK04
        movf    STK00, W
        movwf   STK05
        movf    STK04, W
        call    __muluchar      ; STK02 = hi, STK00 = lo
        movf    STK05, W
        btfsc   STK04, 7
        subwf   STK02, F
        movf    STK04, W
        btfsc   STK05, 7
        subwf   STK02, F
        movf    STK02, W
        return
        end
