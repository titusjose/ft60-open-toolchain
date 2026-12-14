; _gptrput2(ptr W:STK00:STK01, value MSB-first from STK02). Writes to code space are ignored.
        include "rt.inc"
        global  __gptrput2
rt_gput2 code
__gptrput2:
        iorlw   0
        btfss   ZF
        return
        movf    STK01, W
        movwf   FSR
        movf    STK03, W
        movwf   INDF
        incf    FSR, F
        movf    STK02, W
        movwf   INDF
        return
        end
