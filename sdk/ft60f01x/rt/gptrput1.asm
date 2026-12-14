; _gptrput1(ptr W:STK00:STK01, value MSB-first from STK02). Writes to code space are ignored.
        include "rt.inc"
        global  __gptrput, __gptrput1
rt_gput1 code
__gptrput:
__gptrput1:
        iorlw   0
        btfss   ZF
        return
        movf    STK01, W
        movwf   FSR
        movf    STK02, W
        movwf   INDF
        return
        end
