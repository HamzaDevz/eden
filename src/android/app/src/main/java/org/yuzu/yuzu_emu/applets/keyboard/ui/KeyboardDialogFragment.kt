// SPDX-FileCopyrightText: Copyright 2023 yuzu Emulator Project
// SPDX-License-Identifier: GPL-2.0-or-later

package org.yuzu.yuzu_emu.applets.keyboard.ui

import android.app.Dialog
import android.content.DialogInterface
import android.os.Bundle
import android.text.InputFilter
import android.text.InputType
import androidx.appcompat.app.AlertDialog
import androidx.core.widget.doAfterTextChanged
import androidx.fragment.app.DialogFragment
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import org.yuzu.yuzu_emu.R
import org.yuzu.yuzu_emu.applets.keyboard.SoftwareKeyboard
import org.yuzu.yuzu_emu.applets.keyboard.SoftwareKeyboard.KeyboardConfig
import org.yuzu.yuzu_emu.databinding.DialogEditTextBinding
import org.yuzu.yuzu_emu.utils.SerializableHelper.serializable

class KeyboardDialogFragment : DialogFragment() {
    private lateinit var binding: DialogEditTextBinding
    private lateinit var config: KeyboardConfig

    override fun onCreateDialog(savedInstanceState: Bundle?): Dialog {
        binding = DialogEditTextBinding.inflate(layoutInflater)
        config = requireArguments().serializable(CONFIG)!!

        // Set up the input
        binding.editText.hint = config.guide_text
        binding.editText.isSingleLine = !config.enable_return_button
        binding.editText.filters =
            arrayOf<InputFilter>(InputFilter.LengthFilter(config.max_text_length))

        // Handle input type
        var inputType: Int
        when (config.type) {
            SoftwareKeyboard.SwkbdType.Normal.ordinal,
            SoftwareKeyboard.SwkbdType.Qwerty.ordinal,
            SoftwareKeyboard.SwkbdType.Unknown3.ordinal,
            SoftwareKeyboard.SwkbdType.Latin.ordinal,
            SoftwareKeyboard.SwkbdType.SimplifiedChinese.ordinal,
            SoftwareKeyboard.SwkbdType.TraditionalChinese.ordinal,
            SoftwareKeyboard.SwkbdType.Korean.ordinal -> {
                inputType = InputType.TYPE_CLASS_TEXT
                if (config.password_mode == SoftwareKeyboard.SwkbdPasswordMode.Enabled.ordinal) {
                    inputType = inputType or InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
            }
            SoftwareKeyboard.SwkbdType.NumberPad.ordinal -> {
                inputType = InputType.TYPE_CLASS_NUMBER
                if (config.password_mode == SoftwareKeyboard.SwkbdPasswordMode.Enabled.ordinal) {
                    inputType = inputType or InputType.TYPE_NUMBER_VARIATION_PASSWORD
                }
            }
            else -> {
                inputType = InputType.TYPE_CLASS_TEXT
                if (config.password_mode == SoftwareKeyboard.SwkbdPasswordMode.Enabled.ordinal) {
                    inputType = inputType or InputType.TYPE_TEXT_VARIATION_PASSWORD
                }
            }
        }
        binding.editText.inputType = inputType

        // The initial text is the answer if the player submits right away, as on the console
        if (savedInstanceState == null) {
            binding.editText.setText(config.initial_text)
            binding.editText.setSelection(binding.editText.length())
        }

        val headerText =
            config.header_text!!.ifEmpty { resources.getString(R.string.software_keyboard) }
        val okText =
            config.ok_text!!.ifEmpty { resources.getString(R.string.submit) }

        val dialog = MaterialAlertDialogBuilder(requireContext())
            .setTitle(headerText)
            .setView(binding.root)
            .setPositiveButton(okText) { _, _ ->
                SoftwareKeyboard.data.result = SoftwareKeyboard.SwkbdResult.Ok.ordinal
                SoftwareKeyboard.data.text = binding.editText.text.toString()
            }
            .setNegativeButton(resources.getString(android.R.string.cancel)) { _, _ ->
                SoftwareKeyboard.data.result = SoftwareKeyboard.SwkbdResult.Cancel.ordinal
            }
            .create()

        // Games silently refuse a text shorter than the minimum they asked for
        val updateOkButton = {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.isEnabled =
                binding.editText.length() >= config.min_text_length
        }
        dialog.setOnShowListener { updateOkButton() }
        binding.editText.doAfterTextChanged { updateOkButton() }
        return dialog
    }

    override fun onDismiss(dialog: DialogInterface) {
        super.onDismiss(dialog)
        synchronized(SoftwareKeyboard.dataLock) {
            SoftwareKeyboard.dataLock.notifyAll()
        }
    }

    companion object {
        const val TAG = "KeyboardDialogFragment"
        const val CONFIG = "keyboard_config"

        fun newInstance(config: KeyboardConfig?): KeyboardDialogFragment {
            val frag = KeyboardDialogFragment()
            val args = Bundle()
            args.putSerializable(CONFIG, config)
            frag.arguments = args
            return frag
        }
    }
}
