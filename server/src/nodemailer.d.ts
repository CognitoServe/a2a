/** The part of nodemailer used by `mail.ts` (the package ships no types). */
declare module 'nodemailer' {
  export interface Transporter {
    sendMail(message: { readonly from: string; readonly to: string; readonly subject: string; readonly text: string }): Promise<unknown>;
  }
  const nodemailer: { createTransport(options: Readonly<Record<string, unknown>>): Transporter };
  export default nodemailer;
}
