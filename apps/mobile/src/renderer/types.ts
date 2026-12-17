import type { SlotAllocator } from '@bloomshock/art-pipeline';
import type { SkImage } from '@shopify/react-native-skia';

export interface AtlasFrame {
  readonly image: SkImage | null;
  readonly slots: Pick<SlotAllocator, 'get'>;
}

﻿import type { BoardSize, ReactionId, Rarity } from '@bloomshock/art-pipeline';
import type { StormEvent, Weather, Wind } from '@bloomshock/engine';

export type SupportKind = 'copper_reed' | 'mist_fern' | 'canopy';
export interface ConservatoryOccupant {
  readonly id: string;
  readonly cellId: number;
  readonly speciesId: string;
  readonly rarity: Rarity;
  readonly reactions?: readonly ReactionId[] | undefined;
  readonly strikes?: readonly unknown[];
  readonly footprint?: 1 | 2;
  readonly kind?: 'flora' | 'titan' | SupportKind;
  readonly supportKind?: SupportKind;
}
export interface CanvasStrike {
  readonly atMs: number;
  readonly weather?: Weather | undefined;
  readonly events: readonly StormEvent[];
  readonly targetCell?: number | undefined;
}
export interface CanvasDropPoint { readonly x: number; readonly y: number }
export interface CanvasPop {
  readonly id: string;
  readonly cell: number;
  readonly text: string;
  readonly tone?: 'gold' | 'teal' | 'crimson';
}
export interface ConservatoryCanvasProps {
  readonly boardSize: BoardSize;
  readonly warmAtlas?: AtlasFrame | undefined;
  readonly onBoardPaint?: (() => void) | undefined;
  readonly memoryArchitecture?: boolean;
  readonly foregroundFrost?: boolean;
  readonly bundledBoardArt?: boolean;
  readonly staticSpecimens?: boolean;
  readonly paused?: boolean;
  readonly occupants: readonly ConservatoryOccupant[];
  readonly width: number;
  readonly height: number;
  readonly weather?: Weather | undefined;
  readonly wind?: Wind | undefined;
  readonly threat?: { readonly weather: Weather; readonly wind: Wind } | undefined;
  readonly arc?: { readonly fromCell: number; readonly toCell: number } | undefined;
  readonly pops?: readonly CanvasPop[] | undefined;
  readonly strikeEvents?: readonly CanvasStrike[] | undefined;
  readonly selectedCell?: number | null | undefined;
  readonly unlockedCells?: readonly number[] | undefined;
  readonly onCellPress?: ((cell: number) => void) | undefined;
  readonly cellLabels?: Readonly<Record<number, string>> | undefined;
  readonly onCellDrop?: ((cell: number) => void) | undefined;
  /** Optional window coordinates from an external drag, in dp. */
  readonly dropPoint?: CanvasDropPoint | undefined;
  readonly reducedMotion?: boolean | undefined;
}
