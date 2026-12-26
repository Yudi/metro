import { Args, Context, Query, Resolver } from '@nestjs/graphql';
import { Throttle } from '@nestjs/throttler';
import { JourneyPlan, JourneyPlanInput } from './routing.graphql';
import { RoutingService } from './routing.service';

@Resolver()
export class RoutingResolver {
  constructor(private readonly routing: RoutingService) {}

  @Query(() => Boolean, {
    description: 'Indica se o planejamento de rotas está habilitado.',
  })
  routingEnabled(): boolean {
    return this.routing.enabled;
  }

  @Query(() => JourneyPlan, {
    name: 'planJourney',
    description:
      'Planeja uma viagem usando os horários configurados e os dados em tempo real disponíveis. Sem dados em tempo real, os horários publicados são informados como programados.',
  })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  planJourney(
    @Args('request', { type: () => JourneyPlanInput }) request: JourneyPlanInput,
    @Context('request') httpRequest?: Pick<Request, 'signal'>,
  ): Promise<JourneyPlan> {
    return this.routing.plan(request, httpRequest?.signal);
  }
}
