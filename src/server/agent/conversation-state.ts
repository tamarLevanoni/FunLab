import type { z } from 'zod';
import type { checkInput, gameObjective, preferenceField } from '../tools/catalog-schema';

// Keep the group's constraints across turns and scope venue answers by activity ID.
export type ActivityRequest = Omit<z.infer<typeof checkInput>['constraints'], 'venueConditions'> & {
  name?: string | null;
  tags?: string[] | null;
  objectives?: z.infer<typeof gameObjective>[];
  preferredFields?: z.infer<typeof preferenceField>[];
  venueConditions?: Record<string, Record<string, boolean>>;
};

// Remember exactly what was asked so a short reply can be applied to the right field.
export type PendingQuestion =
  | { field: 'venueCondition'; activityId: string; condition: string; text: string }
  | { field: 'participantCount'; text: string };

export type ShownGame = { id: string; name: string };

export type ChatState = {
  request: ActivityRequest;
  pendingQuestion?: PendingQuestion;
  // Remember the games shown so a follow-up can refer to one without repeating its name.
  shownGames: ShownGame[];
};
