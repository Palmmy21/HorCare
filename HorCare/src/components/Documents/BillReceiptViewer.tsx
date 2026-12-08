import { useState } from 'react';
import type { BillLanguage, DormConfig, MonthlyBill, Room } from '../../types';
import { LANGUAGE_OPTIONS } from '../../utils/i18n/billTranslations';
import { issuerFor } from '../../shared/billIssuer';
import { receiptNumber } from '../../shared/invoice';
import { UNIT_CATEGORY_LABELS, categoryOf } from '../../shared/unitCategory';
import { DocumentViewer } from './DocumentViewer';
import { InvoiceDocument } from './InvoiceDocument';

/**
 * ใบเสร็จรับเงิน of a paid bill on its own screen, from the owner's side (การชำระเงิน, ออกบิล & ส่งบิล): the A4 receipt
 * with PDF, picture (save to the phone's album / share) and print, in the tenant's language.
 */
export function BillReceiptViewer({ bill, config, room, tenantName, unitName = 'ห้อง', onClose }: {
  bill: MonthlyBill;
  config: DormConfig;
  room?: Room;
  tenantName?: string;
  unitName?: string;
  onClose: () => void;
}) {
  const bc = config.bill_customization;
  const [lang, setLang] = useState<BillLanguage>(room?.language || bc?.default_language || 'th');
  const unitWord = room?.unit_category ? UNIT_CATEGORY_LABELS[categoryOf(room, config.building_type)] : unitName;
  return (
    <DocumentViewer
      title={`ใบเสร็จรับเงิน ${unitName} ${bill.room_number}`}
      filename={receiptNumber(bill)}
      onClose={onClose}
      allowImage
      actions={
        <select className="doc-viewer-btn doc-viewer-select" value={lang} onChange={e => setLang(e.target.value as BillLanguage)}
          aria-label="ภาษาของใบเสร็จ" title="ภาษาของใบเสร็จ">
          {LANGUAGE_OPTIONS.map(o => <option key={o.code} value={o.code}>{o.flag} {o.nativeName}</option>)}
        </select>
      }
    >
      <InvoiceDocument
        variant="receipt"
        bill={bill}
        issuer={issuerFor(bc, room?.building_name)}
        tenantName={tenantName}
        unitWord={unitWord}
        placeName={room?.building_name}
        due={bc}
        room={room}
        lang={lang}
        secondLang={bc?.bilingual_mode ? bc.secondary_language || 'en' : null}
        template={bc?.invoice_template}
      />
    </DocumentViewer>
  );
}
