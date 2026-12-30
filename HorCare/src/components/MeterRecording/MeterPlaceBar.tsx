import { ArrowLeftRight, MapPin } from 'lucide-react';

interface Props {
  /** The property being recorded, as the owner named it. */
  name: string;
  /** Works at several properties: where to choose another one. */
  changeUrl?: string;
}

/** Which property the readings below belong to: the first thing on the meter page, large enough to read on a phone. */
export default function MeterPlaceBar({ name, changeUrl }: Props) {
  if (!name) return null;
  return (
    <div className="meter-place" role="status">
      <MapPin size={24} aria-hidden />
      <div className="meter-place-text">
        <span>กำลังจดมิเตอร์ของ</span>
        <strong>{name}</strong>
      </div>
      {changeUrl && <a className="btn btn-outline btn-sm" href={changeUrl}><ArrowLeftRight size={15} aria-hidden /> เปลี่ยนหอ</a>}
    </div>
  );
}
