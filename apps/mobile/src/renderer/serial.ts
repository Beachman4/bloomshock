/** Discovery order across every player, starting at 1. */
export const serialLabel = (serial: number) => '#' + String(serial).padStart(4, '0');

export const serialName = (serial: number) => serial === 1 ? `${serialLabel(1)} WORLD DISCOVERY` : serialLabel(serial);
