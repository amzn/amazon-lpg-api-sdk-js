## Reporting a Vulnerability

We kindly ask that you **do not** open a public GitHub issue to report security concerns.

Instead, please submit the issue to the AWS Vulnerability Disclosure Program via [HackerOne](https://hackerone.com/aws_vdp) or send your report via [email](mailto:aws-security@amazon.com).

Amazon Web Services (AWS) practices industry-standard Coordinated Vulnerability Disclosure (CVD) with the goal of reducing adversary advantage while a security vulnerability is being addressed. The [CERT® Guide to Coordinated Vulnerability Disclosure](https://certcc.github.io/CERT-Guide-to-CVD/tutorials/cvd_in_a_nutshell/) provides information about the CVD process, and outlines tools and practices that can help achieve this goal.

For more details, visit the [AWS Vulnerability Reporting Page](https://aws.amazon.com/security/vulnerability-reporting/).

Thank you in advance for collaborating with us to help protect our customers.

## Using the SDK safely

Two things the SDK cannot do for you (see also "Usage" and "Limitations" in the [README](README.md)):

- **Never log `err.body`.** An HTTP error's `body` is the gateway's response exactly as received, and can hold
  credential material: in a signature-mismatch 403, API Gateway quotes the canonical request, with the `x-api-key`
  and `x-amz-security-token` values. The SDK redacts those values in the error's `message`, and keeps `body` out of
  `console.log(err)` and `JSON.stringify(err)`, but reading `err.body` gives the raw text. Log `err.message`,
  `err.status` and `err.requestId` instead.
- **Code in the same process can see the request headers.** Node's `fetch` publishes every request, with its
  headers (`x-api-key`, `authorization`, `x-amz-security-token`), on `node:diagnostics_channel`, and a custom
  transport (`lpg.transport`) receives the signed request. Do not run untrusted code, or diagnostics agents you do
  not trust, in the process that uses the SDK, and treat a custom transport as part of your trusted code.
