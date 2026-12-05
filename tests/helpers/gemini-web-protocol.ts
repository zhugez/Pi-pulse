import type { Tool } from '@earendil-works/pi-ai';
import { Type } from 'typebox';

// Sample TypeBox tools for testing
export const weatherTool: Tool = {
  name: 'get_weather',
  description: 'Get weather for a location',
  parameters: Type.Object({
    location: Type.String(),
    unit: Type.Optional(Type.Union([Type.Literal('celsius'), Type.Literal('fahrenheit')])),
  }),
};
