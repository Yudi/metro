import { Field, ID, ObjectType } from '@nestjs/graphql';
import type { TransitServiceArea } from '@metro/shared/cities';

@ObjectType('TransitServiceArea')
export class ServiceAreaType implements TransitServiceArea {
  @Field(() => ID) id!: string;
  @Field() name!: string;
}
