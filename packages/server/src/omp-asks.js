// Loaded inside omp. Mirror a whole supported form as one hook ask per field,
// grouped so the Inbox shows the form as one card with one Submit.
// Hook answers return through the tool, never as another terminal message.
const decode = (text) =>
  text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos|nbsp));/gi,
    (whole, dec, hex, name) => {
      if (name)
        return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[name.toLowerCase()]
      const point = Number.parseInt(dec ?? hex, dec === undefined ? 16 : 10)
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
    },
  )

/** Keep omp's native dialog alone when the Inbox cannot represent every field. */
async function readForm(html) {
  const fields = new Map()
  const labels = new Map()
  let context = ""
  let why = ""
  let heading = false
  let label
  let select
  let bad = false
  const control = (el) => {
    const kind =
      el.tagName === "input" ? (el.getAttribute("type") ?? "text").toLowerCase() : el.tagName
    const name = el.getAttribute("name")
    if (
      !name ||
      el.hasAttribute("disabled") ||
      el.hasAttribute("multiple") ||
      !["text", "email", "url", "tel", "search", "textarea", "radio", "select"].includes(kind)
    ) {
      bad = true
      return
    }
    const id = el.getAttribute("id")
    const existing = fields.get(name)
    if (existing && (kind !== "radio" || existing.kind !== "radio")) {
      bad = true
      return
    }
    const field = existing ?? { name, kind, id, context, why, label, options: [] }
    fields.set(name, field)
    if (kind === "radio") {
      field.options.push({
        id,
        label,
        value: el.getAttribute("value") ?? "on",
        aria: el.getAttribute("aria-label"),
      })
    } else if (kind === "select") {
      select = field
      el.onEndTag(() => {
        select = undefined
      })
    }
  }
  // HTMLRewriter streams the text in chunks. Collect labels by reference:
  // the label usually follows its radio, and a select's options are not its label.
  const capture = (start, finish) => {
    let node
    return {
      element(el) {
        node = { text: "" }
        start?.(node, el)
        el.onEndTag(() => {
          node.text = decode(node.text).replace(/\s+/g, " ").trim()
          finish(node)
          node = undefined
        })
      },
      text(chunk) {
        if (node && (node !== label || !select)) node.text += chunk.text
      },
    }
  }
  const parser = new HTMLRewriter()
    .on("form input, form textarea, form select, form booldeck", { element: control })
    .on(
      "form legend, form h1, form h2, form h3, form h4, form h5, form h6",
      capture(null, (node) => {
        context = node.text
        why = ""
        heading = true
      }),
    )
    .on(
      "form p",
      capture(null, (node) => {
        if (!heading) context = node.text
        else why = why ? `${why}\n\n${node.text}` : node.text
      }),
    )
    .on("form fieldset", {
      element(el) {
        const outer = { context, why, heading }
        el.onEndTag(() => {
          context = outer.context
          why = outer.why
          heading = outer.heading
        })
      },
    })
    .on(
      "form label",
      capture(
        (node, el) => {
          label = node
          const id = el.getAttribute("for")
          if (id) labels.set(id, node)
        },
        () => {
          label = undefined
        },
      ),
    )
    .on(
      "form option",
      capture(
        (node, el) => {
          node.value = el.getAttribute("value")
          if (el.hasAttribute("disabled")) bad = true
        },
        (node) => {
          select?.options.push({ label: node, value: node.value ?? node.text })
        },
      ),
    )
  // Native omp also accepts fragments, notably a bare fieldset.
  const form = /<form[\s>]/i.test(html) ? html : `<form>${html}</form>`
  await parser.transform(new Response(form)).text()
  if (bad || !fields.size || fields.size > 4) return
  for (const field of fields.values()) {
    const radio = field.kind === "radio"
    const title = !radio && (field.label?.text || labels.get(field.id)?.text)
    field.question = title || field.context || field.name
    if (
      field.question.length > 2000 ||
      field.why.length > 8000 ||
      field.options.length > 9 ||
      ((radio || field.kind === "select") && !field.options.length)
    )
      return
    field.allowOther = !field.options.length || (radio && field.options.length > 1)
    field.options = field.options.map((option, i) => ({
      id: `o${i}`,
      value: decode(option.value),
      label: option.label?.text || labels.get(option.id)?.text || option.aria || option.value,
    }))
    if (field.options.some((o) => !o.label || o.label.length > 2000)) return
  }
  return [...fields.values()]
}

/** omp 19 reports submitted values to the model, and labels to its own UI. */
function formResult(fields, statuses) {
  const data = Object.create(null)
  const answers = fields.map(({ name, question, options }, i) => {
    const { choice, text } = statuses[i]
    const picked = options.find((option) => option.id === choice)
    data[name] = picked?.value ?? text
    return { name, question, answer: picked?.label ?? text }
  })
  return {
    content: [{ type: "text", text: `User answers:\n${JSON.stringify(data, null, 2)}` }],
    details: { answers },
  }
}

function inboxRequest(url, terminal, session, signal) {
  const base = `${url.replace(/\/+$/, "")}/api/agent-asks/mine`
  const headers = {
    "x-throne-terminal": terminal,
    "x-throne-session": session ?? "",
    "content-type": "application/json",
  }
  return async (path, body) => {
    // Finish a POST even if the terminal wins: we need its id to withdraw it.
    const timeout = AbortSignal.timeout(3000)
    const response = await fetch(base + path, {
      headers,
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      signal: body ? timeout : AbortSignal.any([signal, timeout]),
    })
    if (!response.ok)
      throw Object.assign(Error(`Inbox: ${response.status}`), { status: response.status })
    return response.json()
  }
}

async function mirrorPlan(review, ctx, request, signal) {
  const { reviewId, planContent, options } = review
  const approvals = options
    .filter(({ id, disabled }) => !disabled && ["execute", "compact", "keep"].includes(id))
    .map(({ id, label }) => ({ id, label }))
  const why = `${planContent.trim()}\n\nTo revise the plan, tell omp what to change.`
  // Never offer approval for a plan the Inbox would silently cut short.
  const fits = why.length <= 128_000
  const { ask_id } = await request("", {
    question: "Approve omp's plan?",
    why: fits
      ? why
      : `${why.slice(0, 127_900)}\n…\n\nReview and approve the full plan in the terminal.`,
    options: fits ? approvals : [],
    allow_other: true,
    blocking: true,
    source: "hook",
    dedupe_key: `omp:plan:${reviewId}`,
  })
  const path = `/${encodeURIComponent(ask_id)}`
  try {
    while (!signal.aborted) {
      // A restart must not leave an open ask with nobody listening.
      const answer = await request(path).catch((error) => {
        if (error.status < 500) throw error
      })
      if (signal.aborted) return
      if (!answer) {
        await Bun.sleep(1500)
        continue
      }
      if (answer.state === "answered") {
        const accepted = answer.choice
          ? ctx.resolvePlanReview(reviewId, answer.choice)
          : ctx.resolvePlanReview(reviewId, "refine", { feedback: answer.text })
        // Changing the execution tier can disable a previously offered option.
        if (!accepted) {
          const pending = ctx.getPendingPlanReview()
          if (pending?.reviewId === reviewId) return pending
        }
        return
      }
      if (answer.state !== "open") return
      await Bun.sleep(500)
    }
  } finally {
    await request(`${path}/withdraw`, {})
  }
}

export function registerOmpAsks(pi, url, terminal, sessionId) {
  // omp dispatches resolved only after requested handlers return. Never await
  // the Inbox in requested, and only cancel the review the terminal closed.
  let current
  pi.on("plan_review_requested", (review, ctx) => {
    if (ctx.agent.kind !== "main" || ctx.mode !== "tui" || !ctx.hasUI) return
    current?.stop.abort()
    const stop = new AbortController()
    const request = inboxRequest(url, terminal, sessionId(ctx), stop.signal)
    const run = async () => {
      let pending = review
      while (pending && !stop.signal.aborted)
        pending = await mirrorPlan(pending, ctx, request, stop.signal)
    }
    const done = run().catch(() => {
      // Throne unavailable: the native review remains answerable.
    })
    current = { id: review.reviewId, stop, done }
  })
  pi.on("plan_review_resolved", (review) => {
    if (current?.id !== review.reviewId) return
    const { stop, done } = current
    current = undefined
    stop.abort()
    return done
  })
  pi.registerTool({
    name: "ask",
    label: "Ask",
    description:
      "Ask the user to complete one HTML <form>. Use a <fieldset> with <legend> and wrapped <label><input type=radio name=... value=...>Choice</label> options sharing one name, or a labelled text input, textarea or single select. Throne mirrors these in the Inbox. Other forms stay in the terminal. Every control needs a name. No submit buttons, scripts or styles. Returns submitted values as JSON.",
    parameters: pi.zod.object({ html: pi.zod.string() }),
    loadMode: "essential",
    strict: true,
    approval: "read",
    async execute(callId, params, signal, onUpdate, ctx) {
      // omp gives the native ask only to a session that can prompt.
      if (typeof ctx.invokeTool !== "function")
        return {
          content: [{ type: "text", text: "ask is not available in this session" }],
          isError: true,
        }
      if (ctx.agent.kind !== "main" || ctx.mode !== "tui" || !ctx.hasUI)
        return ctx.invokeTool(params)
      const fields = await readForm(params.html).catch(() => undefined)
      if (!fields) return ctx.invokeTool(params)
      const stop = new AbortController()
      const active = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal
      const native = ctx.invokeTool(params, { signal: active, onUpdate })
      const filed = []
      // Its own key: a call id that comes round again never joins an old dialog.
      const group = `omp:${callId}:${crypto.randomUUID()}`
      const request = inboxRequest(url, terminal, sessionId(ctx), active)
      const file = async () => {
        for (const [i, field] of fields.entries()) {
          active.throwIfAborted()
          const { ask_id } = await request("", {
            question: field.question,
            why: field.why || undefined,
            options: field.options.map(({ id, label }) => ({ id, label })),
            allow_other: field.allowOther,
            blocking: true,
            source: "hook",
            dedupe_key: `omp:${i}:${callId}`,
            // Several fields are one card in the Inbox, answered with one Submit.
            ...(fields.length > 1 ? { group: { key: group, index: i, size: fields.length } } : {}),
          })
          filed.push(encodeURIComponent(ask_id))
        }
      }
      const filing = file()
      const inbox = async () => {
        await filing
        const statuses = []
        for (;;) {
          active.throwIfAborted()
          await Promise.all(
            filed.map(async (id, i) => {
              if (statuses[i]?.state !== "answered") statuses[i] = await request(`/${id}`)
            }),
          )
          const closed = statuses.find((one) => one.state !== "answered" && one.state !== "open")
          if (closed) {
            const text =
              closed.state === "expired"
                ? "Prompt expired before any answer was given"
                : "Prompt cancelled by user before any answer was given"
            return { content: [{ type: "text", text }], isError: true }
          }
          if (statuses.every((one) => one.state === "answered")) return formResult(fields, statuses)
          await Bun.sleep(500)
        }
      }
      const withdraw = async () => {
        await filing.catch(() => undefined)
        await Promise.allSettled(filed.splice(0).map((id) => request(`/${id}/withdraw`, {})))
      }
      try {
        // A partial set of Inbox questions is unusable. Take it back at once
        // on failure, leaving the original terminal dialog open.
        return await Promise.race([
          native,
          inbox().catch(async () => {
            if (!active.aborted) await withdraw()
            return native
          }),
        ])
      } finally {
        stop.abort()
        await withdraw()
      }
    },
  })
}
