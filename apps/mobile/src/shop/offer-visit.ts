import type { SkuId } from '@bloomshock/engine';

type OfferEvent = 'offer_impression' | 'offer_dismissed';
type CardBounds = { y: number; height: number };

export class StoreOfferVisit {
  private readonly cards = new Map<SkuId, CardBounds>();
  private readonly seen = new Set<SkuId>();
  private readonly resolved = new Set<SkuId>();
  private sheet: { id: SkuId; shown: boolean; purchased: boolean } | undefined;
  private payment: { id: SkuId; dismissed: boolean } | undefined;
  private height = 0;
  private offset = 0;

  constructor(private readonly contextual: SkuId, private readonly emit: (event: OfferEvent, id: SkuId) => void) {}

  card(ids: readonly SkuId[], bounds: CardBounds) {
    for (const id of ids) this.cards.set(id, bounds);
    this.checkVisibility();
  }

  viewport(height: number, offset = this.offset) {
    this.height = height;
    this.offset = offset;
    this.checkVisibility();
  }

  openSheet(id: SkuId) {
    this.sheet = { id, shown: false, purchased: false };
  }

  showSheet() {
    if (!this.sheet) return;
    this.sheet.shown = true;
    this.impression(this.sheet.id);
  }

  startPayment(id: SkuId) {
    this.payment = { id, dismissed: false };
  }

  finishPayment(purchased: boolean) {
    const payment = this.payment;
    this.payment = undefined;
    if (!payment) return;
    const { id, dismissed } = payment;
    if (purchased) {
      this.resolved.add(id);
      if (this.sheet?.id === id) this.sheet.purchased = true;
    } else if (dismissed) {
      this.dismiss(id);
    }
  }

  closeSheet() {
    if (this.sheet?.shown && !this.sheet.purchased) this.dismiss(this.sheet.id);
    this.sheet = undefined;
    this.checkVisibility();
  }

  closeStore() {
    if (this.seen.has(this.contextual) && !this.resolved.has(this.contextual)) this.dismiss(this.contextual);
  }

  private checkVisibility() {
    if (this.sheet || this.height <= 0) return;
    for (const [id, { y, height }] of this.cards) {
      const visible = Math.min(y + height, this.offset + this.height) - Math.max(y, this.offset);
      if (height > 0 && visible >= Math.min(height / 2, 96, this.height / 2)) this.impression(id);
    }
  }

  private impression(id: SkuId) {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.emit('offer_impression', id);
  }

  private dismiss(id: SkuId) {
    if (this.payment?.id === id) {
      this.payment.dismissed = true;
      return;
    }
    this.resolved.add(id);
    this.emit('offer_dismissed', id);
  }
}
