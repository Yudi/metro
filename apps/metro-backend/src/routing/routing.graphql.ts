import {
  Field,
  Float,
  ID,
  InputType,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { Type } from 'class-transformer';
import { Allow, ValidateNested } from 'class-validator';
import type {
  RoutingBoardingSuggestion,
  RoutingBusAlternative,
  RoutingGeometry,
  RoutingItinerary,
  RoutingLeg,
  RoutingLiveInfo,
  RoutingLocation,
  RoutingPlan,
  RoutingPlace,
  RoutingRailGuidance,
  RoutingStep,
  RoutingTransitMode,
} from '@metro/shared/routing-contracts';

export enum JourneyTransitMode {
  BUS = 'BUS',
  RAIL = 'RAIL',
}

export enum JourneyPreference {
  EARLIEST_ARRIVAL = 'EARLIEST_ARRIVAL',
  FEWER_TRANSFERS = 'FEWER_TRANSFERS',
  LESS_WALKING = 'LESS_WALKING',
}

export enum JourneyPlanStatus {
  OK = 'OK',
  NO_ROUTES = 'NO_ROUTES',
  UNAVAILABLE = 'UNAVAILABLE',
}

export enum JourneyLegMode {
  BUS = 'BUS',
  RAIL = 'RAIL',
  WALK = 'WALK',
}

registerEnumType(JourneyTransitMode, { name: 'JourneyTransitMode' });
registerEnumType(JourneyPreference, { name: 'JourneyPreference' });
registerEnumType(JourneyPlanStatus, { name: 'JourneyPlanStatus' });
registerEnumType(JourneyLegMode, { name: 'JourneyLegMode' });

@InputType()
export class JourneyLocationInput implements RoutingLocation {
  @Field(() => Float)
  @Allow()
  latitude!: number;

  @Field(() => Float)
  @Allow()
  longitude!: number;

  @Field()
  @Allow()
  label!: string;
}

@InputType()
export class JourneyPlanInput {
  // Allow the global whitelist pipe; routing.validation.ts validates values.
  @Field(() => JourneyLocationInput)
  @Type(() => JourneyLocationInput)
  @ValidateNested()
  origin!: JourneyLocationInput;

  @Field(() => JourneyLocationInput)
  @Type(() => JourneyLocationInput)
  @ValidateNested()
  destination!: JourneyLocationInput;

  @Field({ nullable: true })
  @Allow()
  departureTime?: string;

  @Field(() => [JourneyTransitMode])
  @Allow()
  modes!: RoutingTransitMode[];

  @Field(() => JourneyPreference, { nullable: true })
  @Allow()
  preference?: JourneyPreference;
}

@ObjectType()
export class JourneyPlace implements RoutingPlace {
  @Field()
  label!: string;

  @Field(() => Float)
  latitude!: number;

  @Field(() => Float)
  longitude!: number;

  @Field({ nullable: true })
  stopId?: string;

  @Field({ nullable: true })
  parentStopId?: string;

  @Field({ nullable: true })
  stopCode?: string;

  @Field({ nullable: true })
  platform?: string;

  @Field(() => Float, { nullable: true })
  level?: number;
}

@ObjectType()
export class JourneyGeometry implements RoutingGeometry {
  @Field()
  points!: string;

  @Field(() => Float)
  precision!: number;
}

@ObjectType()
export class JourneyStep implements RoutingStep {
  @Field()
  relativeDirection!: string;

  @Field()
  streetName!: string;

  @Field(() => Float)
  distance!: number;

  @Field(() => Float, { nullable: true })
  fromLevel?: number;

  @Field(() => Float, { nullable: true })
  toLevel?: number;
}

@ObjectType()
export class JourneyBoardingSuggestion implements RoutingBoardingSuggestion {
  @Field()
  featureId!: string;

  @Field()
  featureType!: string;

  @Field()
  label!: string;

  @Field(() => String)
  purpose!: 'EXIT' | 'TRANSFER' | 'PLATFORM_ACCESS';

  @Field(() => [Float])
  carPositions!: number[];

  @Field(() => [Float])
  doorPositions!: number[];

  @Field()
  positionLabel!: string;

  @Field({ nullable: true })
  targetLineCode?: string;
}

@ObjectType()
export class JourneyRailGuidance implements RoutingRailGuidance {
  @Field()
  lineCode!: string;

  @Field()
  stationCode!: string;

  @Field()
  stationName!: string;

  @Field()
  directionName!: string;

  @Field(() => String, { nullable: true })
  disembarkingSide?: 'left' | 'right' | 'both';

  @Field(() => [JourneyBoardingSuggestion])
  suggestions!: JourneyBoardingSuggestion[];

  @Field()
  notice!: string;
}

@ObjectType()
export class JourneyBusAlternative implements RoutingBusAlternative {
  @Field(() => ID)
  id!: string;

  @Field()
  routeId!: string;

  @Field()
  tripId!: string;

  @Field({ nullable: true })
  directionId?: string;

  @Field({ nullable: true })
  routeShortName?: string;

  @Field({ nullable: true })
  routeLongName?: string;

  @Field({ nullable: true })
  routeColor?: string;

  @Field({ nullable: true })
  routeTextColor?: string;

  @Field({ nullable: true })
  headsign?: string;

  @Field()
  startTime!: string;

  @Field()
  endTime!: string;

  @Field()
  scheduledStartTime!: string;

  @Field()
  scheduledEndTime!: string;

  @Field(() => Float)
  duration!: number;

  @Field()
  realTime!: boolean;

  @Field()
  estimatedTimetable!: boolean;
}

@ObjectType()
export class JourneyLiveInfo implements RoutingLiveInfo {
  @Field()
  checkedAt!: string;

  @Field({ nullable: true })
  status?: string;

  @Field({ nullable: true })
  nextArrivalTime?: string;

  @Field()
  notice!: string;
}

@ObjectType()
export class JourneyLeg implements RoutingLeg {
  @Field(() => ID)
  id!: string;

  @Field(() => JourneyLegMode)
  mode!: RoutingLeg['mode'];

  @Field(() => JourneyPlace)
  from!: JourneyPlace;

  @Field(() => JourneyPlace)
  to!: JourneyPlace;

  @Field()
  startTime!: string;

  @Field()
  endTime!: string;

  @Field()
  scheduledStartTime!: string;

  @Field()
  scheduledEndTime!: string;

  @Field(() => Float)
  duration!: number;

  @Field(() => Float, { nullable: true })
  distance?: number;

  @Field()
  realTime!: boolean;

  @Field()
  estimatedTimetable!: boolean;

  @Field({ nullable: true })
  routeId?: string;

  @Field({ nullable: true })
  routeShortName?: string;

  @Field({ nullable: true })
  routeLongName?: string;

  @Field({ nullable: true })
  routeColor?: string;

  @Field({ nullable: true })
  routeTextColor?: string;

  @Field({ nullable: true })
  directionId?: string;

  @Field({ nullable: true })
  headsign?: string;

  @Field({ nullable: true })
  tripId?: string;

  @Field(() => JourneyPlace, { nullable: true })
  tripTo?: JourneyPlace;

  @Field(() => [JourneyPlace])
  intermediateStops!: JourneyPlace[];

  @Field(() => JourneyGeometry, { nullable: true })
  geometry?: JourneyGeometry;

  @Field(() => [JourneyStep])
  steps!: JourneyStep[];

  @Field(() => String, { nullable: true })
  walkKind?: RoutingLeg['walkKind'];

  @Field({ nullable: true })
  interlineWithPreviousLeg?: boolean;

  @Field(() => JourneyRailGuidance, { nullable: true })
  railGuidance?: JourneyRailGuidance;

  @Field(() => JourneyLiveInfo, { nullable: true })
  liveInfo?: JourneyLiveInfo;

  @Field(() => [JourneyBusAlternative], { nullable: true })
  busAlternatives?: RoutingBusAlternative[];
}

@ObjectType()
export class JourneyItinerary implements RoutingItinerary {
  @Field(() => ID)
  id!: string;

  @Field()
  startTime!: string;

  @Field()
  endTime!: string;

  @Field(() => Float)
  duration!: number;

  @Field(() => Float)
  transfers!: number;

  @Field(() => Float)
  walkingDuration!: number;

  @Field(() => Float)
  walkingDistance!: number;

  @Field(() => [JourneyLeg])
  legs!: JourneyLeg[];
}

@ObjectType()
export class JourneyPlan implements RoutingPlan {
  @Field(() => JourneyPlanStatus)
  status!: RoutingPlan['status'];

  @Field(() => [JourneyItinerary])
  itineraries!: JourneyItinerary[];

  @Field(() => [String])
  warnings!: string[];

  @Field()
  generatedAt!: string;
}
