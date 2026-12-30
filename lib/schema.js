'use strict'
// Discovery metadata is deliberately conservative. Actions2 remains the final validator.
module.exports = function schemaFor(sails, tool) {
  const action = sails._actions[tool.action]
  if (!action || typeof action.toJSON !== 'function')
    throw new Error('MCP requires an existing Actions2 action')
  const definition = action.toJSON()
  if (tool.inputSchema)
    return { schema: structuredClone(tool.inputSchema), definition }
  const properties = {}
  const required = []
  for (const [name, input] of Object.entries(definition.inputs || {})) {
    if (!['string', 'number', 'boolean'].includes(input.type)) {
      throw new Error(
        `MCP action ${tool.action} needs an explicit inputSchema for ${name}`,
      )
    }
    properties[name] = { type: input.type }
    if (input.description) properties[name].description = input.description
    if (input.isIn) properties[name].enum = input.isIn
    if (input.required) required.push(name)
  }
  return {
    schema: {
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    },
    definition,
  }
}
