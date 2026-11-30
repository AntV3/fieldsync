import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Check } from 'lucide-react'
import { supabase } from '../../lib/supabase'
import { isValidEmail, generateCode, StepIndicator, PasswordInput, hasVerifiedMFAFactor } from './authUtils'
import Logo from '../Logo'
import TermsAgreement from '../legal/TermsAgreement'
import { termsAcceptanceMetadata, recordTermsAcceptance } from '../../lib/legal'

export default function RegisterCompany({ onShowToast }) {
  const navigate = useNavigate()

  const [loading, setLoading] = useState(false)
  const [agreedToTerms, setAgreedToTerms] = useState(false)
  const [registerStep, setRegisterStep] = useState(1)
  const [registerCompanyName, setRegisterCompanyName] = useState('')
  const [registerName, setRegisterName] = useState('')
  const [registerEmail, setRegisterEmail] = useState('')
  const [registerPassword, setRegisterPassword] = useState('')
  const [createdCompany, setCreatedCompany] = useState(null)
  // When Supabase email confirmation is on, signUp returns no session — the
  // user must confirm before they can sign in, so skip the dashboard redirect.
  const [needsEmailConfirmation, setNeedsEmailConfirmation] = useState(false)

  // Once the company is created, the new admin is already signed in. Send them
  // straight into the app's main menu (dashboard). We give a brief window so the
  // access codes stay visible, then redirect automatically. Reloading on the
  // /register route lets the guest-only guard forward the authenticated user to
  // /dashboard once their session is picked up.
  const goToDashboard = () => window.location.reload()

  useEffect(() => {
    if (registerStep === 3 && createdCompany && !needsEmailConfirmation) {
      const timer = setTimeout(goToDashboard, 6000)
      return () => clearTimeout(timer)
    }
  }, [registerStep, createdCompany, needsEmailConfirmation])

  const handleRegisterCompany = async () => {
    if (loading) return
    if (!registerName.trim()) {
      onShowToast('Enter your name', 'error')
      return
    }
    if (!registerEmail.trim() || !isValidEmail(registerEmail)) {
      onShowToast('Enter a valid email address', 'error')
      return
    }
    if (registerPassword.length < 8) {
      onShowToast('Password must be 8+ characters', 'error')
      return
    }

    setLoading(true)
    try {
      const normalizedEmail = registerEmail.toLowerCase().trim()
      const companyCodeGenerated = generateCode(6)
      const officeCodeGenerated = generateCode(6)

      // Step 1: Create auth user
      let userId
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email: normalizedEmail,
        password: registerPassword,
        options: { data: termsAcceptanceMetadata() }
      })

      const userAlreadyExists = authError?.message?.includes('already registered') ||
        (authData?.user && authData.user.identities?.length === 0)

      if (userAlreadyExists) {
        const { data: signInData, error: signInError } = await supabase.auth.signInWithPassword({
          email: normalizedEmail,
          password: registerPassword
        })

        if (signInError) {
          onShowToast('An account with this email already exists. Use your existing password or sign in instead.', 'error')
          return
        }
        await recordTermsAcceptance(supabase)

        const { data: existingUser } = await supabase
          .from('users')
          .select('id, company_id')
          .eq('id', signInData.user.id)
          .maybeSingle()

        if (existingUser?.company_id) {
          await supabase.auth.signOut()
          onShowToast('An account with this email already exists. Sign in instead.', 'error')
          return
        }

        // signInWithPassword above brought the session up at AAL1 with no
        // MFA challenge. If this account already has TOTP enrolled, sign
        // them out and send them through /login/office rather than running
        // register_company (which would attach the new company to a session
        // that never proved the second factor).
        if (await hasVerifiedMFAFactor()) {
          await supabase.auth.signOut()
          onShowToast('An account with this email already exists. Sign in with your authenticator first.', 'error')
          navigate('/login/office')
          return
        }

        userId = signInData.user.id
      } else if (authError) {
        throw authError
      } else {
        userId = authData.user?.id
        if (!userId) throw new Error('Failed to create account')
        setNeedsEmailConfirmation(!authData.session)
      }

      // Step 2: Try atomic RPC registration
      const { data: rpcResult, error: rpcError } = await supabase.rpc('register_company', {
        p_user_id: userId,
        p_user_email: normalizedEmail,
        p_user_name: registerName.trim(),
        p_company_name: registerCompanyName.trim(),
        p_company_code: companyCodeGenerated,
        p_office_code: officeCodeGenerated
      })

      if (rpcError) {
        // SECURITY: Never fall back to client-side direct inserts.
        // Client-side inserts allow attackers to self-assign admin roles.
        console.error('register_company RPC failed:', rpcError.message)
        throw new Error('Company registration is temporarily unavailable. Please try again later.')
      }

      if (!rpcResult) {
        throw new Error('Company registration failed. Please try again.')
      }

      setCreatedCompany({
        name: registerCompanyName.trim(),
        code: companyCodeGenerated,
        officeCode: officeCodeGenerated
      })
      setRegisterStep(3)

    } catch (err) {
      console.error('Registration error:', err)
      onShowToast(err.message || 'Error creating company', 'error')
    } finally {
      setLoading(false)
    }
  }

  // Step 3: Success
  if (registerStep === 3 && createdCompany) {
    return (
      <div className="entry-container">
        <div className="entry-card entry-card-wide animate-scale-in">
          <div className="entry-success-icon">
            <Check size={32} />
          </div>
          <h2 className="entry-success-title">Company Created</h2>
          <p className="entry-success-message">
            <strong>{createdCompany.name}</strong> is ready to go.
            Save these codes to share with your team.
          </p>

          <div className="entry-codes-grid">
            <div className="entry-code-card">
              <span className="entry-code-label">Company Code</span>
              <span className="entry-code-value">{createdCompany.code}</span>
              <span className="entry-code-hint">Share with all employees</span>
            </div>
            <div className="entry-code-card">
              <span className="entry-code-label">Office Code</span>
              <span className="entry-code-value">{createdCompany.officeCode}</span>
              <span className="entry-code-hint">Office staff only</span>
            </div>
          </div>

          <p className="entry-codes-warning">
            Save these codes now. You can also find them in your company settings later.
          </p>

          {needsEmailConfirmation ? (
            <>
              <button
                className="entry-login-btn"
                onClick={() => navigate('/login/office')}
                style={{ marginTop: '0.5rem' }}
              >
                Go to Sign In
              </button>
              <p className="entry-hint" style={{ marginTop: '0.75rem' }}>
                We sent a confirmation link to <strong>{registerEmail.toLowerCase().trim()}</strong>.
                Confirm your email, then sign in to open your dashboard.
              </p>
            </>
          ) : (
            <>
              <button
                className="entry-login-btn"
                onClick={goToDashboard}
                style={{ marginTop: '0.5rem' }}
              >
                Go to Dashboard
              </button>
              <p className="entry-hint" style={{ marginTop: '0.75rem' }}>
                Taking you to your dashboard automatically&hellip;
              </p>
            </>
          )}
        </div>
      </div>
    )
  }

  // Step 1: Company info
  if (registerStep === 1) {
    return (
      <div className="entry-container">
        <div className="entry-card animate-fade-in">
          <button className="entry-back" onClick={() => navigate('/')}>
            <ArrowLeft size={20} />
          </button>

          <Logo className="entry-logo" showPoweredBy={false} />
          <StepIndicator steps={['Company', 'Your Account']} currentStep={1} />
          <p className="entry-subtitle">Register your company</p>
          <p className="entry-hint">Set up your company on FieldSync — free during beta, no credit card required</p>

          <div className="entry-form">
            <input
              type="text"
              value={registerCompanyName}
              onChange={(e) => setRegisterCompanyName(e.target.value)}
              placeholder="Company Name"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && registerCompanyName.trim()) {
                  setRegisterStep(2)
                }
              }}
            />
            <button
              className="entry-login-btn"
              onClick={() => setRegisterStep(2)}
              disabled={!registerCompanyName.trim()}
            >
              Continue
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Step 2: Admin account
  return (
    <div className="entry-container">
      <div className="entry-card animate-fade-in">
        <button className="entry-back" onClick={() => setRegisterStep(1)}>
          <ArrowLeft size={20} />
        </button>

        <Logo className="entry-logo" showPoweredBy={false} />
        <StepIndicator steps={['Company', 'Your Account']} currentStep={2} />
        <div className="entry-company-badge">{registerCompanyName}</div>
        <p className="entry-subtitle">Create your admin account</p>

        <div className="entry-form">
          <input
            type="text"
            value={registerName}
            onChange={(e) => setRegisterName(e.target.value)}
            placeholder="Your Name"
            autoFocus
          />
          <input
            type="email"
            value={registerEmail}
            onChange={(e) => setRegisterEmail(e.target.value)}
            placeholder="Email"
            className={registerEmail && !isValidEmail(registerEmail) ? 'input-error' : ''}
          />
          <PasswordInput
            value={registerPassword}
            onChange={(e) => setRegisterPassword(e.target.value)}
            placeholder="Password (8+ characters)"
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleRegisterCompany()
            }}
            showStrength={true}
          />
          <TermsAgreement checked={agreedToTerms} onChange={setAgreedToTerms} />
          <button
            className="entry-login-btn"
            onClick={handleRegisterCompany}
            disabled={loading || !agreedToTerms || !registerName.trim() || !isValidEmail(registerEmail) || registerPassword.length < 8}
          >
            {loading ? (
              <span className="btn-loading">
                <div className="spinner-small" />
                Setting up company...
              </span>
            ) : 'Create Company'}
          </button>
        </div>

        <p className="entry-join-note">
          You'll be the administrator. Company and office codes will be generated for you.
        </p>
      </div>
    </div>
  )
}
