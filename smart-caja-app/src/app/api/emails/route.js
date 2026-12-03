import { NextResponse } from 'next/server'
import { Resend } from 'resend'
import { timingSafeEqual } from 'crypto'

const resendApiKey = process.env.RESEND_API_KEY || ''
const resend = resendApiKey ? new Resend(resendApiKey) : null

function tokensMatch(providedHeader, expectedSecret) {
  if (!providedHeader || !expectedSecret) return false
  const expected = `Bearer ${expectedSecret}`
  const a = Buffer.from(providedHeader, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export async function POST(req) {
  try {
    const emailSecret = process.env.INTERNAL_EMAIL_API_TOKEN
    if (!emailSecret) {
      return NextResponse.json({ error: 'Servicio de email interno no configurado' }, { status: 503 })
    }

    const authHeader = req.headers.get('authorization')
    if (!tokensMatch(authHeader, emailSecret)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { to, subject, html } = await req.json()

    if (!to || !subject || !html) {
      return NextResponse.json({ error: 'Faltan parámetros' }, { status: 400 })
    }

    if (!resend) {
      // Si no hay API key, solo lo logueamos en la consola para no romper el flujo
      console.log('--- MOCK EMAIL ---')
      console.log('To:', to)
      console.log('Subject:', subject)
      console.log('--- END EMAIL ---')
      return NextResponse.json({ success: true, mocked: true })
    }

    const data = await resend.emails.send({
      from: 'Smart Caja <hola@cajasmart.com.ar>', // Cambiar a tu dominio verificado
      to: [to],
      subject: subject,
      html: html,
    })

    return NextResponse.json({ success: true, data })
  } catch (error) {
    console.error('Error al enviar email:', error)
    return NextResponse.json({ error: 'Error interno' }, { status: 500 })
  }
}
