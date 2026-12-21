export default {
  id: "plain",
  title: "Plain Provider",
  optionsSchema: {
    safeParse(value) {
      return { success: true, data: value ?? {} }
    },
  },
  create(ctx) {
    return {
      tick() {
        ctx.setStatus({ level: "ok", summary: "ok" })
      },
    }
  },
}
