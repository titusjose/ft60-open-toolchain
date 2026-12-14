; Signed 8x8 -> 16 multiplies. libsdcc has all three in one object (_mulschar.c), so all three must be
; ours, or the linker pulls libsdcc's copy for one of them and reports duplicate symbols.
; int _mulschar (signed char a [W],   signed char b [STK00])   -> W:STK00
; int _mulsuchar(signed char a [W],   unsigned char b [STK00]) -> W:STK00
; int _muluschar(unsigned char a [W], signed char b [STK00])   -> W:STK00
; Unsigned product, then hi -= (signed operand < 0 ? other operand : 0) for each signed operand.
; __muluchar uses STK00..STK03 only, so STK04/STK05 survive the call.
        include "rt.inc"
        global  __mulschar
        global  __mulsuchar
        global  __muluschar
        extern  __muluchar
rt_muls8 code
__muluschar:
        movwf   STK05           ; unsigned operand
        movf    STK00, W
        movwf   STK04           ; signed operand
        movf    STK05, W
        goto    ms8_su
__mulsuchar:
        movwf   STK04           ; signed operand
        movf    STK00, W
        movwf   STK05           ; unsigned operand
        movf    STK04, W
ms8_su:
        call    __muluchar      ; STK02 = hi, STK00 = lo
        movf    STK05, W
        btfsc   STK04, 7
        subwf   STK02, F
        movf    STK02, W
        return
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
