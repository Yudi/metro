import { transitConfig } from '../../cities/transit-city';
import { localTime } from '@metro/shared/cities/clock';
import {
  HEADWAY_BUCKETS,
  type ExtendedNextTrainLineCode,
  type HeadwayBucketId,
} from '@metro/shared/utils';
import {
  HeadwayPassageDetection,
  TrainSnapshot,
} from './headway-tracking.types';

export function getCompletedBucketObservedAt(
  bucketId: HeadwayBucketId,
  now = new Date(),
  timeZone = transitConfig.city.timeZone,
): Date {
  const bucket = HEADWAY_BUCKETS.find(({ id }) => id === bucketId);
  if (!bucket) return now;

  const local = localTime(now, timeZone);
  let end = local.toPlainDate().toPlainDateTime()
    .add({ minutes: bucket.endMinutes })
    .toZonedDateTime(timeZone);
  if (end.epochMilliseconds > now.getTime()) end = end.subtract({ days: 1 });
  return new Date(end.epochMilliseconds);
}

export async function detectHeadwayPassages({
  lineCode,
  stationCode,
  previous,
  currentTrains,
  fetchedAt,
  recordPassage,
}: HeadwayPassageDetection): Promise<void> {
  const prevByDirection = groupByDirection(previous.trains);
  const currByDirection = groupByDirection(currentTrains);

  for (const [direction, prevTrains] of prevByDirection) {
    const currTrains = currByDirection.get(direction) ?? [];

    for (const prevTrain of prevTrains) {
      if (!wasAtPlatform(prevTrain)) {
        continue;
      }

      const stillPresent = currTrains.some((current) =>
        isSamePlatformTrain(prevTrain, current, lineCode),
      );
      if (!stillPresent) {
        await recordPassage(
          lineCode,
          stationCode,
          direction,
          fetchedAt,
          prevTrain.arrivalTime,
        );
      }
    }

    if (lineCode !== 'L4') {
      continue;
    }

    for (const prevTrain of prevTrains) {
      const arrivalMs = parseArrivalToMs(
        prevTrain.arrivalTime,
        previous.fetchedAt,
      );
      if (arrivalMs === null || arrivalMs - fetchedAt > 180_000) {
        continue;
      }

      const stillPresent = currTrains.some((current) => {
        if (current.destinationCode !== prevTrain.destinationCode) {
          return false;
        }
        const currentArrivalMs = parseArrivalToMs(
          current.arrivalTime,
          fetchedAt,
        );
        return (
          currentArrivalMs !== null &&
          Math.abs(currentArrivalMs - arrivalMs) < 120_000
        );
      });

      if (!stillPresent) {
        await recordPassage(
          lineCode,
          stationCode,
          direction,
          Math.min(arrivalMs, fetchedAt),
          prevTrain.arrivalTime,
        );
      }
    }
  }
}

export function wasAtPlatform(train: TrainSnapshot): boolean {
  return (
    train.isAtPlatform === true || train.trainPositionStatus === 'at_station'
  );
}

export function isAtPlatform(
  train: Pick<TrainSnapshot, 'isAtPlatform' | 'trainPositionStatus'>,
): boolean {
  return (
    train.isAtPlatform === true || train.trainPositionStatus === 'at_station'
  );
}

export function isSamePlatformTrain(
  previous: TrainSnapshot,
  current: TrainSnapshot,
  lineCode: ExtendedNextTrainLineCode,
): boolean {
  if (current.destinationCode !== previous.destinationCode) return false;
  if (current.arrivalTime === previous.arrivalTime) return true;

  if (lineCode === 'L8' || lineCode === 'L9') {
    if (isAtPlatform(current)) return true;

    const previousStation = normalizeStationName(
      previous.trainCurrentStationName,
    );
    const currentStation = normalizeStationName(
      current.trainCurrentStationName,
    );
    return previousStation !== '' && previousStation === currentStation;
  }

  return false;
}

export function normalizeStationName(stationName: string): string {
  return stationName.trim().toLocaleLowerCase('pt-BR');
}

export function parseArrivalToMs(
  arrivalTime: string,
  fetchedAt: number,
): number | null {
  const clockTime = parseClockArrivalTime(arrivalTime, fetchedAt);
  if (clockTime !== null) {
    return clockTime;
  }

  const parsed = Date.parse(arrivalTime);
  return Number.isNaN(parsed) ? null : parsed;
}

export function parseClockArrivalTime(
  arrivalTime: string,
  fetchedAt: number,
  timeZone = transitConfig.city.timeZone,
): number | null {
  const match = arrivalTime.match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  if (minutes > 59 || !Number.isFinite(fetchedAt)) return null;
  const day = localTime(fetchedAt, timeZone).toPlainDate();
  const arrival = day.toPlainDateTime().add({ hours, minutes }).toZonedDateTime(timeZone);
  return arrival.epochMilliseconds < fetchedAt - 6 * 3600_000
    ? arrival.add({ days: 1 }).epochMilliseconds
    : arrival.epochMilliseconds;
}

export function groupByDirection(
  trains: TrainSnapshot[],
): Map<string, TrainSnapshot[]> {
  const map = new Map<string, TrainSnapshot[]>();
  for (const train of trains) {
    const list = map.get(train.destinationName);
    if (list) {
      list.push(train);
    } else {
      map.set(train.destinationName, [train]);
    }
  }
  return map;
}
