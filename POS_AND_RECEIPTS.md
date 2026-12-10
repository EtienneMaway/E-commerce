# POS Device Compatibility & Receipt Printing

## 1. Can the APK run on a POS device?

**Yes — if the POS device runs Android.** The vast majority of modern POS terminals do:

| Brand / Model | Android? | Notes |
|---|---|---|
| Sunmi V2, T2, P2 | ✅ Android 7.1+ | Very common in DRC/Africa. Has built-in thermal printer. |
| PAX A920, A930 | ✅ Android 7+ | Has built-in printer. Requires APK signing approval. |
| Newland N910, MT90 | ✅ Android | Has built-in printer. |
| Verifone Carbon | ✅ Android | More restricted — may require vendor approval. |
| Ingenico Axium | ✅ Android | Developer mode needed for sideloading. |
| Generic Android POS | ✅ Android | Easiest to sideload on. |

> ⚠️ **Branded POS devices (PAX, Verifone, Ingenico)** often lock the launcher and require apps to be signed through their enterprise portal. **Generic/white-label Android POS** and **Sunmi** devices are the easiest to sideload on — just enable Unknown Sources and install the APK directly.

### How to install the APK on a POS device

1. Build the APK with EAS:
   ```bash
   eas build --platform android --profile preview
   # "preview" profile produces a plain APK (not AAB), suitable for sideloading
   ```

2. Make sure `eas.json` has a `preview` profile:
   ```json
   {
     "build": {
       "preview": {
         "android": {
           "buildType": "apk"
         }
       }
     }
   }
   ```

3. Transfer the APK to the device via USB, QR code download, or direct link.

4. On the POS device:
   - Go to **Settings → Security** (or Privacy)
   - Enable **Install from Unknown Sources** (sometimes called "Install unknown apps")
   - Open the APK file and tap Install

5. The app will appear on the Android launcher like any other app.

### Screen size considerations

Most POS devices have screens between 5" and 8". The app's current layout (NativeWind, flex-based) will adapt automatically. No special work needed unless you want to optimize for landscape orientation.

---

## 2. Adding Receipt Generation

There are two approaches depending on what hardware is available:

### Approach A — HTML Receipt via System Print Dialog (simplest, works everywhere)

Uses `expo-print` (already in Expo SDK — no native changes needed).

**What it prints:** An HTML receipt shown in the Android print dialog. The user can print to any connected printer (Bluetooth, WiFi, or the POS device's built-in printer if it exposes a standard Android print service).

#### Step 1 — Install the package

```bash
cd apps/mobile
npx expo install expo-print expo-sharing
```

#### Step 2 — Create `lib/receipt.ts`

```typescript
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

export interface ReceiptItem {
  productName: string;
  qty: number;
  unitPrice: number;   // selling price per unit (after markup)
  total: number;
}

export interface ReceiptData {
  items: ReceiptItem[];
  grandTotal: number;
  currency: string;        // 'USD' or 'FC'
  markupPct: number;
  date: string;            // formatted date string
  sellerName?: string;     // optional — from user profile
}

function buildReceiptHtml(data: ReceiptData): string {
  const rows = data.items
    .map(
      (item) => `
      <tr>
        <td style="padding: 4px 0; text-transform: capitalize;">${item.productName}</td>
        <td style="text-align: center; padding: 4px 8px;">${item.qty}</td>
        <td style="text-align: right; padding: 4px 0;">${item.unitPrice.toFixed(2)}</td>
        <td style="text-align: right; padding: 4px 0; font-weight: bold;">${item.total.toFixed(2)}</td>
      </tr>`,
    )
    .join('');

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8" />
      <style>
        body { font-family: monospace; font-size: 13px; padding: 16px; max-width: 320px; margin: 0 auto; }
        h2   { text-align: center; font-size: 16px; margin: 0 0 4px; }
        p    { text-align: center; color: #555; font-size: 11px; margin: 0 0 12px; }
        table { width: 100%; border-collapse: collapse; }
        thead tr { border-bottom: 1px solid #000; }
        tfoot tr { border-top: 2px solid #000; }
        th   { padding: 4px 0; text-align: left; font-size: 11px; text-transform: uppercase; }
        th:nth-child(2) { text-align: center; }
        th:nth-child(3), th:nth-child(4) { text-align: right; }
        .total-row td { font-weight: bold; font-size: 14px; padding-top: 8px; }
        .footer { text-align: center; color: #777; font-size: 10px; margin-top: 16px; }
        .divider { border-top: 1px dashed #ccc; margin: 12px 0; }
      </style>
    </head>
    <body>
      <h2>${data.sellerName ? data.sellerName : 'Sales Receipt'}</h2>
      <p>${data.date}</p>
      <div class="divider"></div>
      <table>
        <thead>
          <tr>
            <th>Product</th>
            <th>Qty</th>
            <th>Price</th>
            <th>Total</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr class="total-row">
            <td colspan="3">TOTAL</td>
            <td style="text-align: right;">${data.currency} ${data.grandTotal.toFixed(2)}</td>
          </tr>
        </tfoot>
      </table>
      <div class="divider"></div>
      <p class="footer">Markup: ${data.markupPct}% &nbsp;|&nbsp; Thank you!</p>
    </body>
    </html>
  `;
}

/** Opens the system print dialog */
export async function printReceipt(data: ReceiptData): Promise<void> {
  const html = buildReceiptHtml(data);
  await Print.printAsync({ html });
}

/** Generates a PDF and opens the share sheet (save / send via WhatsApp, etc.) */
export async function shareReceiptAsPdf(data: ReceiptData): Promise<void> {
  const html = buildReceiptHtml(data);
  const { uri } = await Print.printToFileAsync({ html });
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: 'Share Receipt' });
  }
}
```

#### Step 3 — Hook into `RecordSaleModal` after a successful sale

In `RecordSaleModal.tsx`, after `invalidate()` succeeds (inside `handleSubmit` / `handleConfirmOverrides`), show an Alert offering to print:

```typescript
import { printReceipt, shareReceiptAsPdf } from '../../lib/receipt';
import { useAuthStore } from '../../store/auth.store';

// Inside the component, read the user's display name:
const currentUser = useAuthStore((s) => s.currentUser);

// Replace the invalidate() + handleClose() block with:
const finalizeSale = async (soldItems: CartItem[]): Promise<void> => {
  invalidate();

  const receiptData = {
    items: soldItems.map((item) => {
      const unitPrice = parseFloat(item.unitCost) * (1 + markupPct / 100);
      return {
        productName: item.productName,
        qty: item.qty,
        unitPrice,
        total: unitPrice * item.qty,
      };
    }),
    grandTotal,
    currency: 'USD',           // or read from currency store
    markupPct,
    date: new Date().toLocaleString(),
    sellerName: currentUser?.username,
  };

  handleClose();

  Alert.alert(
    '✅ Sale recorded',
    'Would you like a receipt?',
    [
      { text: 'Print', onPress: () => void printReceipt(receiptData) },
      { text: 'Share PDF', onPress: () => void shareReceiptAsPdf(receiptData) },
      { text: 'Skip', style: 'cancel' },
    ],
  );
};
```

Then call `finalizeSale(cartArray)` instead of `invalidate(); handleClose()`.

---

### Approach B — Direct Thermal Printing via ESC/POS (for POS devices with built-in printers)

This approach sends raw ESC/POS commands directly to the thermal printer embedded in the POS device (e.g. Sunmi's built-in printer). It is faster and produces a narrower, traditional receipt — no print dialog.

> ⚠️ This requires **ejecting from Expo managed workflow** (running `expo prebuild`) and adding a native module. Only do this if you specifically target POS hardware with built-in printers.

#### Recommended library

```bash
cd apps/mobile
npx expo install react-native-thermal-receipt-printer-image
# OR for Sunmi devices specifically:
# react-native-sunmi-printer (wraps Sunmi's official SDK)
```

Then run prebuild to generate native directories:
```bash
npx expo prebuild --clean
```

#### Sunmi-specific (most common POS in DRC)

Sunmi devices expose their printer through a bound Android service. The library `react-native-sunmi-printer` wraps this:

```typescript
import SunmiPrinter from 'react-native-sunmi-printer';

export async function printThermalReceipt(data: ReceiptData): Promise<void> {
  await SunmiPrinter.initPrinter();
  await SunmiPrinter.setAlignment(1); // center
  await SunmiPrinter.printerText(`${data.sellerName ?? 'Receipt'}\n`);
  await SunmiPrinter.setAlignment(0); // left
  await SunmiPrinter.printerText(`Date: ${data.date}\n`);
  await SunmiPrinter.printLine();
  for (const item of data.items) {
    await SunmiPrinter.printerText(
      `${item.productName.toUpperCase().padEnd(16)} x${item.qty}  ${item.total.toFixed(2)}\n`
    );
  }
  await SunmiPrinter.printLine();
  await SunmiPrinter.setFontSize(32);
  await SunmiPrinter.printerText(`TOTAL: ${data.currency} ${data.grandTotal.toFixed(2)}\n`);
  await SunmiPrinter.setFontSize(24);
  await SunmiPrinter.printerText(`Markup: ${data.markupPct}%  Thank you!\n\n\n`);
  await SunmiPrinter.cutPaper();
}
```

---

## 3. Recommended path

| Situation | Use |
|---|---|
| Generic Android phone / tablet | Approach A (expo-print) |
| Sunmi POS device | Approach A first, then upgrade to Sunmi native if needed |
| PAX / Newland POS | Approach A (use Android print service the POS exposes) |
| Need WhatsApp-able PDF receipt | Approach A — `shareReceiptAsPdf` |
| Must print silently, no dialog | Approach B (native ESC/POS) |

**Start with Approach A.** It works on every Android device including POS terminals without any native code changes, and the user gets a familiar print dialog. If the client specifically buys Sunmi hardware and wants one-tap silent printing, layer in Approach B later.
