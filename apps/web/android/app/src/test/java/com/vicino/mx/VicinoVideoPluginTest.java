package com.vicino.mx;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** Numbers cross the bridge as JSON, so the plugin gets an Integer or a Long depending on their size. */
public class VicinoVideoPluginTest {

    @Test
    public void readsWholeNumbersOfAnySize() {
        assertEquals(Long.valueOf(0), VicinoVideoPlugin.wholeNumber(0));
        assertEquals(Long.valueOf(3_006_876), VicinoVideoPlugin.wholeNumber(3_006_876));
        assertEquals(Long.valueOf(3_000_000_000L), VicinoVideoPlugin.wholeNumber(3_000_000_000L));
    }

    @Test
    public void ignoresAnythingElse() {
        assertNull(VicinoVideoPlugin.wholeNumber(null));
        assertNull(VicinoVideoPlugin.wholeNumber("3006876"));
        assertNull(VicinoVideoPlugin.wholeNumber(1.5));
        assertNull(VicinoVideoPlugin.wholeNumber(Double.MAX_VALUE));
    }
}
