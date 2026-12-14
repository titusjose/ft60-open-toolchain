; unsigned char _gptrget1(generic pointer W:STK00:STK01) -> W.   Tag 0x00 = RAM, anything else = code.
; FT60F01X RAM is below 0x100, so FSR alone addresses it (no IRP bit on this chip).
        include "rt.inc"
        global  __gptrget, __gptrget1
        extern  __codeptrget1
rt_gget1 code
__gptrget:
__gptrget1:
        iorlw   0
        btfss   ZF
        goto    __codeptrget1
        movf    STK01, W
        movwf   FSR
        movf    INDF, W
        return
        end
