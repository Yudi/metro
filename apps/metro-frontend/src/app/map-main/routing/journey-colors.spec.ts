import { journeyBadgeColor, journeyColor, journeyTextColor } from './journey-colors';
import { JOURNEY_STORY_LINE_SEQUENCE_PLAN, JOURNEY_STORY_PLAN } from './routing.fixtures';

describe('Journey service colors', () => {
  it('prefers the supplied color and recovers known rail colors without guessing bus colors', () => {
    const rail = JOURNEY_STORY_LINE_SEQUENCE_PLAN.itineraries.flatMap((trip) => trip.legs)
      .find((leg) => leg.routeShortName === 'L3');
    if (!rail) throw new Error('Missing rail fixture');
    expect(journeyColor({ ...rail, routeColor: ' #012345 ' })).toBe('#012345');
    expect(journeyColor({ ...rail, routeColor: undefined })).toBe('#E61B3B');
    expect(journeyColor({ ...rail, routeColor: 'invalid', mode: 'BUS' }, '#abcdef')).toBe('#abcdef');
  });

  it('uses the project contrast choice even when the feed sends black on red', () => {
    const rail = JOURNEY_STORY_LINE_SEQUENCE_PLAN.itineraries[0].legs[0];
    const red = { ...rail, routeColor: 'e61b3b', routeTextColor: '000000' };
    expect(journeyColor(red)).toBe('#e61b3b');
    expect(journeyTextColor(red)).toBe('#ffffff');
    expect(journeyBadgeColor(red)).toBe('rgb(219, 25, 56)');
    const yellow = { ...rail, routeColor: 'fcdf13', routeTextColor: '000000' };
    expect(journeyBadgeColor(yellow)).toBe('#fcdf13');
    expect(journeyTextColor(yellow)).toBe('#000000');
  });

  it('keeps the alternate bus distinct and chooses readable text on each service', () => {
    const bus = JOURNEY_STORY_PLAN.itineraries[0].legs.find((leg) => leg.mode === 'BUS');
    const alternative = bus?.busAlternatives?.[0];
    if (!bus || !alternative) throw new Error('Missing bus fixtures');
    expect(journeyColor(bus)).toBe('#0082BA');
    expect(journeyTextColor(bus)).toBe('#ffffff');
    expect(journeyBadgeColor(bus)).not.toBe(journeyColor(bus));
    expect(journeyColor(alternative)).toBe('#782F40');
    expect(journeyTextColor(alternative)).toBe('#ffffff');
  });
});
